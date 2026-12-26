import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testConfig } from '../testing/config.ts';
import { worstCaseConfig } from '../testing/worst-config.ts';
import { RULES_CLOCK } from '../testing/zone.ts';
import { CORE_PACK_MAX_CHARS, renderCorePack } from './pack.ts';
import { CONTEXT_MAX_CHARS, renderSessionContext, TEAM_RULES_MAX_CHARS, teamRulesPart, type TeamRules } from './team-rules.ts';

const COMMAND = 'teamrig';

describe('renderSessionContext', () => {
  const core = renderCorePack(testConfig(), COMMAND, 'win32', RULES_CLOCK);
  const context = (...files: TeamRules[]) => renderSessionContext(core, files, COMMAND);
  const own = (text: string, path = 'rules.md'): TeamRules => ({ ancestor: undefined, path, text });
  const above = (team: string, text: string): TeamRules => ({ ancestor: team, path: `teams/${team}/rules.md`, text });
  const ROOT_TITLE = "Team app's rules (a team above yours; they win over a lower team's)";

  it('fits a core pack at its cap and a team rules file at its cap together under Claude Code\'s context cap', () => {
    const atCap = 'c'.repeat(CORE_PACK_MAX_CHARS);
    const text = 'x'.repeat(TEAM_RULES_MAX_CHARS);
    const full = renderSessionContext(atCap, [own(text)], COMMAND);
    assert.ok(full.endsWith(`# Your team's rules\n${text}`), 'the team file shows in full, not as a pointer');
    assert.ok(full.length <= CONTEXT_MAX_CHARS, `${full.length} > ${CONTEXT_MAX_CHARS}`);
  });

  it('is the core pack alone without team rules', () => {
    assert.equal(context(), core);
    assert.equal(context(own(' \n')), core);
  });

  it("shows a team's rules file at its size limit in full beside the worst-case core", () => {
    const text = 'x'.repeat(TEAM_RULES_MAX_CHARS);
    const full = renderSessionContext(renderCorePack(worstCaseConfig(), COMMAND, 'win32', RULES_CLOCK), [own(text)], COMMAND);
    assert.ok(full.endsWith(`# Your team's rules\n${text}`));
    assert.ok(full.length <= CONTEXT_MAX_CHARS);
  });

  it("appends the team's rules when they fit", () => {
    assert.equal(context(own('- Ship on Fridays.\n')), `${core}\n\n# Your team's rules\n- Ship on Fridays.`);
  });

  it('points to rules that are too long, and stays inside the context cap', () => {
    const text = 'x'.repeat(TEAM_RULES_MAX_CHARS + 1);
    assert.equal(
      renderSessionContext('CORE', [own(text, 'home/rules.md')], COMMAND),
      `CORE\n\nYour team's rules are in home/rules.md (${text.length} characters; this start has room for ${TEAM_RULES_MAX_CHARS}): read them now.`,
    );
    const capped = context(own(text, `/${'p'.repeat(CONTEXT_MAX_CHARS)}`));
    assert.ok(capped.length <= CONTEXT_MAX_CHARS);
    assert.match(capped, /run `teamrig doctor`/);
  });

  it('names the room the context cap leaves when a long core, not the file, is the cause', () => {
    // A file inside its own cap that a core past CORE_PACK_MAX_CHARS still pushes over the context cap.
    const long = 'c'.repeat(CONTEXT_MAX_CHARS - TEAM_RULES_MAX_CHARS);
    const file = 'x'.repeat(TEAM_RULES_MAX_CHARS - 10);
    const before = `${long}\n\n# Your team's rules\n`;
    assert.equal(
      renderSessionContext(long, [own(file)], COMMAND),
      `${long}\n\nYour team's rules are in rules.md (${file.length} characters; this start has room for ${CONTEXT_MAX_CHARS - before.length}): read them now.`,
    );
  });

  it('shows the teams above first, root first, each under its own heading', () => {
    assert.equal(
      context(above('app', '- Root rule.'), above('web', '- Web rule.'), own('- Own rule.')),
      [
        core,
        `# ${ROOT_TITLE}\n- Root rule.`,
        "# Team web's rules (a team above yours; they win over a lower team's)\n- Web rule.",
        "# Your team's rules\n- Own rule.",
      ].join('\n\n'),
    );
  });

  it('shares one size limit across the files, pointing to the one that no longer fits', () => {
    const root = 'r'.repeat(2_000);
    assert.equal(
      renderSessionContext('CORE', [above('app', root), own('o'.repeat(1_000))], COMMAND),
      `CORE\n\n# ${ROOT_TITLE}\n${root}\n\nYour team's rules are in rules.md (1000 characters; this start has room for ${TEAM_RULES_MAX_CHARS - 2_000}): read them now.`,
    );
  });

  it('still shows a short file below a long one that gets a pointer', () => {
    const root = 'r'.repeat(TEAM_RULES_MAX_CHARS + 250);
    assert.equal(
      renderSessionContext('CORE', [above('app', root), own('- Own rule.')], COMMAND),
      `CORE\n\n${ROOT_TITLE} are in teams/app/rules.md (${root.length} characters; this start has room for ${TEAM_RULES_MAX_CHARS}): read them now.\n\n# Your team's rules\n- Own rule.`,
    );
  });

  it('skips an empty file above', () => {
    assert.equal(context(above('app', '\n'), own('- Own rule.')), `${core}\n\n# Your team's rules\n- Own rule.`);
  });

  it('ends without a pointer when even the doctor line no longer fits', () => {
    const full = 'c'.repeat(CONTEXT_MAX_CHARS - 10);
    assert.equal(renderSessionContext(full, [own('x', `/${'p'.repeat(CONTEXT_MAX_CHARS)}`)], COMMAND), full);
  });
});

describe('teamRulesPart', () => {
  const own = (text: string): TeamRules => ({ ancestor: undefined, path: 'rules.md', text });
  const HEADING = "\n\n# Your team's rules\n";

  it('is only the text that follows a start of the given length, empty without team rules (T1376)', () => {
    assert.equal(teamRulesPart([own('- Own rule.')], 100, COMMAND), `${HEADING}- Own rule.`);
    assert.equal(teamRulesPart([], 100, COMMAND), '');
  });

  it('counts the room it names from the length of the start before it', () => {
    const used = CONTEXT_MAX_CHARS - 1_000;
    assert.equal(
      teamRulesPart([own('x'.repeat(2_000))], used, COMMAND),
      `\n\nYour team's rules are in rules.md (2000 characters; this start has room for ${1_000 - HEADING.length}): read them now.`,
    );
  });

  it("titles a project's rules file the session's AI CLI cannot read after the team's own, sharing their room (T6158)", () => {
    const project: TeamRules = { ancestor: undefined, project: 'CLAUDE.md', path: 'app/CLAUDE.md', text: '- Ship small.' };
    const title = "Rules from this project's CLAUDE.md (the team's other AI CLIs read it; yours does not)";
    assert.equal(teamRulesPart([own('- Own rule.'), project], 100, COMMAND), `${HEADING}- Own rule.\n\n# ${title}\n- Ship small.`);
    const long = { ...project, text: 'x'.repeat(TEAM_RULES_MAX_CHARS + 1) };
    assert.equal(
      teamRulesPart([long], 100, COMMAND),
      `\n\n${title} are in app/CLAUDE.md (${TEAM_RULES_MAX_CHARS + 1} characters; this start has room for ${TEAM_RULES_MAX_CHARS}): read them now.`,
    );
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CliHarness, TEAM, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';
import { formatConfig } from '../config/load.ts';
import { KEPT_PUSH_RULE, keptPushLineOf, SUB_TEAMS, teamConfigOf, teamHomeOf, treeHarness } from '../testing/team-tree.ts';
import { readRulesChanges } from '../rules/changes.ts';
import { TEAM_RULES_MAX_CHARS } from '../rules/team-rules.ts';
import { EXIT } from './runtime.ts';

const LEAD_UNSET =
  'You are the `lead` session of team `app` (name `app-lead`, roles: lead). $TEAMRIG_SESSION is not set here, so pass --session lead to every `teamrig` task and inbox command.';

function textOf(result: CliResult): string {
  assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
  assert.equal(result.stdout.length, 1);
  return result.stdout[0] ?? '';
}

describe('teamrig rules', () => {
  it('gives a tab with no session set the rules and its identity, and tells it to pass --session', async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(join(TEAM_HOME, 'rules.md'), 'Ship small.');
    const text = textOf(await kit.run(['rules', '--session', 'lead']));
    assert.match(text, /^# Team rules \(teamrig core\)/);
    assert.ok(text.includes(`\n\n${LEAD_UNSET}\n`));
    assert.ok(text.endsWith("# Your team's rules\nShip small."));
  });

  it("shows the rules of each team above the session's, root first, then its own, skipping a team without a file", async () => {
    const kit = await treeHarness();
    for (const team of ['app', 'web', 'ui']) {
      await kit.files.write(join(teamHomeOf(team), 'rules.md'), `- ${team} rule.`);
    }
    const above = (team: string) => `# Team ${team}'s rules (a team above yours; they win over a lower team's)\n- ${team} rule.`;
    const ui = textOf(await kit.run(['rules', '--session', 'lead'], { env: { TEAMRIG_TEAM: 'ui' } }));
    assert.ok(ui.endsWith([above('app'), above('web'), "# Your team's rules\n- ui rule."].join('\n\n')), ui);
    const ops = textOf(await kit.run(['rules', '--session', 'lead'], { env: { TEAMRIG_TEAM: 'ops' } }));
    assert.ok(ops.endsWith(`\n\n${above('app')}`), ops);
    const app = textOf(await kit.run(['rules', '--session', 'lead']));
    assert.ok(app.endsWith("\n\n# Your team's rules\n- app rule."), app);
  });

  it("lists the kept local rules of each team above the session's, root first and tagged, and its own untagged", async () => {
    const kit = await treeHarness({ ruleConflicts: [KEPT_PUSH_RULE] });
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], ruleConflicts: [{ ...KEPT_PUSH_RULE, text: 'Commit when green.' }] }));
    const ui = textOf(await kit.run(['rules', '--session', 'lead'], { env: { TEAMRIG_TEAM: 'ui' } }));
    const web = '- (team web) ~/CLAUDE.md "Commit when green." wins over rule 15';
    assert.ok(ui.includes(['Kept local rules [ruleConflicts]:', keptPushLineOf('app'), web].join('\n')), ui);
    const app = textOf(await kit.run(['rules', '--session', 'lead']));
    assert.ok(app.includes('Kept local rules [ruleConflicts]:\n- ~/CLAUDE.md "Push when green." wins over rule 15'), app);
  });

  it('takes the session from $TEAMRIG_SESSION without the note, and asks when there is none', async () => {
    const kit = new CliHarness(TEAM);
    const fromEnv = textOf(await kit.run(['rules'], { env: { TEAMRIG_SESSION: 'alpha' } }));
    assert.ok(fromEnv.includes('You are the `alpha` session of team `app` (name `app-alpha`). Message the lead as `app-lead`.\n'));
    const none = textOf(await kit.run(['rules'], { env: { TEAMRIG_SESSION: ' ' } }));
    assert.match(none, /No session is set \(\$TEAMRIG_SESSION\): ask the user which session you are/);
  });

  it('refuses a session not on the team, and a team with no config', async () => {
    const unknown = await new CliHarness(TEAM).run(['rules', '--session', 'zulu']);
    assert.equal(unknown.code, EXIT.refused);
    assert.match(unknown.stdout[0] ?? '', /^REFUSED .*zulu/);
    const noConfig = await new CliHarness(null).run(['rules']);
    assert.equal(noConfig.code, EXIT.refused);
    assert.match(noConfig.stdout[0] ?? '', /^REFUSED no team config at .*; create it with: teamrig team create app --sessions <id,id>$/);
  });
});

describe('teamrig rules write', () => {
  const RULES = join(TEAM_HOME, 'rules.md');
  const LOG = join(TEAM_HOME, 'state', 'rules-changes.jsonl');
  const NEXT = '- Ship small.\n- Test first.\n';

  it('shows the change and writes nothing without --yes', async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(RULES, '- Ship small.\n');
    const result = await kit.run(['rules', 'write', '--session', 'lead', '--text', NEXT]);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, [`PREVIEW ${RULES}: 14 -> 28 characters, 0 line(s) removed, 1 added; nothing written (add --yes to write)`]);
    assert.equal(await kit.files.read(RULES), '- Ship small.\n');
    assert.equal(await kit.files.read(LOG), undefined);
  });

  it('writes the text with --yes and logs the whole text before and after, an absent file as blank', async () => {
    const kit = new CliHarness(TEAM);
    const first = await kit.run(['rules', 'write', '--session', 'lead', '--text', '- Ship small.\n', '--yes']);
    assert.match(first.stdout[0] ?? '', /^WROTE .*: 0 -> 14 characters, 0 line\(s\) removed, 1 added; the old text is in .*rules-changes\.jsonl/);
    await kit.run(['rules', 'write', '--session', 'lead', '--text', NEXT, '--yes']);
    assert.equal(await kit.files.read(RULES), NEXT);
    const { changes, skipped } = readRulesChanges((await kit.files.read(LOG)) ?? '');
    assert.equal(skipped, 0);
    assert.deepEqual(
      changes.map(({ session, before, after }) => [session, before, after]),
      [
        ['lead', '', '- Ship small.\n'],
        ['lead', '- Ship small.\n', NEXT],
      ],
    );
  });

  it('writes and logs nothing when the file already holds the text', async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(RULES, NEXT);
    const result = await kit.run(['rules', 'write', '--session', 'lead', '--text', NEXT, '--yes']);
    assert.deepEqual(result.stdout, [`UNCHANGED ${RULES} already holds this text; nothing written`]);
    assert.equal(await kit.files.read(LOG), undefined);
  });

  it('refuses a session that is not the lead, a blank text, one over the size cap and one holding a secret', async () => {
    const kit = new CliHarness(TEAM);
    const refusals = [
      { argv: ['--session', 'alpha', '--text', NEXT], reason: /^REFUSED only the lead .*writes the team's rules\.md/ },
      { argv: ['--session', 'lead', '--text', '  \n'], reason: /^REFUSED --text is blank/ },
      { argv: ['--session', 'lead', '--text', 'x'.repeat(TEAM_RULES_MAX_CHARS + 1)], reason: /^REFUSED the text is \d+ characters, over the/ },
      {
        argv: ['--session', 'lead', '--text', `- Rule.${' '.repeat(TEAM_RULES_MAX_CHARS)}`],
        reason: new RegExp(`^REFUSED the text is ${TEAM_RULES_MAX_CHARS + 7} characters, over the`),
      },
      { argv: ['--session', 'lead', '--text', `- Key: ghp_${'a'.repeat(36)}`], reason: /^REFUSED the text looks like it holds a secret/ },
    ];
    for (const { argv, reason } of refusals) {
      const result = await kit.run(['rules', 'write', ...argv, '--yes']);
      assert.equal(result.code, EXIT.refused, argv.join(' '));
      assert.match(result.stdout[0] ?? '', reason);
    }
    assert.equal(await kit.files.read(RULES), undefined);
  });

  it('refuses a text holding a bidi mark, an escape or a zero-width character, and logs nothing, while line breaks and tabs pass', async () => {
    const kit = new CliHarness(TEAM);
    for (const hidden of ['- Ship \u202esmall.\n', '- Ship \x1b[8msmall.\n', '- Ship\u200b small.\n', '- Ship small.\u{e0041}\n']) {
      const result = await kit.run(['rules', 'write', '--session', 'lead', '--text', hidden, '--yes']);
      assert.equal(result.code, EXIT.refused, JSON.stringify(hidden));
      assert.match(result.stdout[0] ?? '', /^REFUSED the text holds a control character or invisible format character/);
    }
    assert.equal(await kit.files.read(RULES), undefined);
    assert.equal(await kit.files.read(LOG), undefined);
    const plain = await kit.run(['rules', 'write', '--session', 'lead', '--text', '- Ship\tsmall.\r\n- Test first.\n', '--yes']);
    assert.equal(plain.code, EXIT.ok, plain.stdout.join('\n'));
  });

  it("writes only the team the caller leads: a sub-team's lead its own rules, never the team above's, and refuses a session of another team", async () => {
    const kit = await treeHarness();
    await kit.files.write(RULES, '- app rule.');
    const web = await kit.run(['rules', 'write', '--session', 'lead', '--text', '- web rule.', '--yes'], { env: { TEAMRIG_TEAM: 'web' } });
    assert.equal(web.code, EXIT.ok, web.stdout.join('\n'));
    assert.equal(await kit.files.read(join(teamHomeOf('web'), 'rules.md')), '- web rule.');
    assert.equal(await kit.files.read(RULES), '- app rule.');
    const outsider = await kit.run(['rules', 'write', '--session', 'alpha', '--text', '- mine.', '--yes'], { env: { TEAMRIG_TEAM: 'web' } });
    assert.equal(outsider.code, EXIT.refused);
  });
});

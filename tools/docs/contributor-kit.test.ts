import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_COMMITS } from '../../src/config/defaults.ts';
import { descriptionOf } from '../../src/skills/lint.ts';
import { checkDocs, type DocFile } from './doc-check.ts';

/**
 * The contributor kit, held to the repo so none of it can drift: the root CLAUDE.md (the rules on every turn), the
 * project skills in .claude/skills (the steps of each repeated job) and CONTRIBUTING.md (the methodology both point
 * to). Each skill is named after its folder, with a short plain description and a verified date; CLAUDE.md and
 * CONTRIBUTING name every skill; each repo path the kit quotes exists; its links resolve; and its commit size limits
 * are the ones teamrig applies to a team's pushes.
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SKILLS = '.claude/skills';
const MAX_DESCRIPTION_WORDS = 30;

const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8').replaceAll('\r\n', '\n');
const frontmatterOf = (text: string): string => /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';

const folders = readdirSync(join(ROOT, SKILLS), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const skills: readonly DocFile[] = folders.map((folder) => ({ path: `${SKILLS}/${folder}/SKILL.md`, text: read(`${SKILLS}/${folder}/SKILL.md`) }));
const rules: DocFile = { path: 'CLAUDE.md', text: read('CLAUDE.md') };
const contributing: DocFile = { path: 'CONTRIBUTING.md', text: read('CONTRIBUTING.md') };
const kit: readonly DocFile[] = [rules, contributing, ...skills];

/** A repo path quoted in backticks, such as `src/cli/run.ts`; a pattern with a placeholder (`<name>`, `*`) is not one. */
const REPO_PATH = /`((?:src|tools|plugins|docs|\.github|\.githooks|\.claude)\/[^`]*)`/g;
const quotedPaths = (doc: DocFile): string[] =>
  [...doc.text.matchAll(REPO_PATH)].map((match) => match[1] ?? '').filter((path) => !/[<>*\s]/.test(path));

describe('the contributor kit', () => {
  it('reads the project skills from .claude/skills', () => {
    assert.deepEqual(folders, ['dev-add-adapter', 'dev-add-command', 'dev-add-config-key', 'dev-every-ai-cli', 'dev-github-intake', 'dev-ship-change', 'dev-ship-release', 'dev-update-docs']);
  });

  for (const skill of skills) {
    describe(skill.path, () => {
      const front = frontmatterOf(skill.text);

      it('is named after its folder', () => {
        assert.equal(/^name:\s*(\S+)\s*$/m.exec(front)?.[1], skill.path.split('/').at(-2));
      });

      it(`has a description of at most ${MAX_DESCRIPTION_WORDS} words, a plain YAML value with no ": " in it`, () => {
        const description = descriptionOf(front);
        assert.ok(description !== null, `${skill.path} has a description`);
        assert.ok(description.split(/\s+/).length <= MAX_DESCRIPTION_WORDS, description);
        assert.doesNotMatch(description, /:\s/);
      });

      it('grants no tools, and says when its steps last held', () => {
        assert.doesNotMatch(front, /^allowed-tools\s*:/m);
        assert.match(skill.text, /^Last verified: \d{4}-\d{2}-\d{2}$/m);
      });
    });
  }

  it('names every project skill in CLAUDE.md and CONTRIBUTING.md', () => {
    for (const doc of [rules, contributing]) {
      assert.deepEqual(folders.filter((folder) => !doc.text.includes(`\`${folder}\``)), [], doc.path);
    }
  });

  it('quotes only repo paths that exist, and skips a pattern with a placeholder', () => {
    assert.deepEqual(quotedPaths({ path: 'x.md', text: '`src/cli/run.ts`, `src/<name>.test.ts`, `docs/*.md`' }), ['src/cli/run.ts']);
    const missing = kit.flatMap((doc) => quotedPaths(doc).filter((path) => !existsSync(join(ROOT, path))).map((path) => `${doc.path}: ${path}`));
    assert.deepEqual(missing, []);
  });

  it('has relative links and anchors that resolve', () => {
    const report = checkDocs(kit, (target) => existsSync(join(ROOT, target)));
    assert.deepEqual(report.problems, []);
  });

  it("gives the commit size limits teamrig applies to a team's pushes", () => {
    const limit = `${DEFAULT_COMMITS.maxLines} changed non-test lines or ${DEFAULT_COMMITS.maxFiles} non-test`;
    const trailer = `\`${DEFAULT_COMMITS.largeCommitTrailer}: <reason>\``;
    for (const doc of [rules, contributing, ...skills.filter((skill) => skill.path.includes('dev-ship-change'))]) {
      assert.ok(doc.text.replace(/\s+/g, ' ').includes(limit), `${doc.path} names ${limit}`);
      assert.ok(doc.text.includes(trailer), `${doc.path} names ${trailer}`);
    }
  });

  // A queued `npm run check` before each push repeated CI's whole suite on a shared host, 20 min or more a run, and
  // held every queued step behind it (T7542): the push's own gate and required CI are the checks.
  it('makes the push the gate, ordering no npm run check before it in the rules, CONTRIBUTING.md or a skill', () => {
    const checkBeforePush = [
      /^\s*\d+\.\s+(?:Run\s+)?`npm run check`/m,
      /`npm run check` before you push/,
      /`npm run check` yourself first/,
      /and `npm run check`\.\s*$/m,
      /`npm run check` passes locally/,
    ];
    const template: DocFile = { path: '.github/pull_request_template.md', text: read('.github/pull_request_template.md') };
    for (const doc of [...kit, template]) {
      const text = doc.text.replace(/\n\s+/g, ' ');
      for (const order of checkBeforePush) {
        assert.doesNotMatch(doc.text, order, `${doc.path} orders npm run check before a push`);
        assert.doesNotMatch(text, order, `${doc.path} orders npm run check before a push`);
      }
    }
    assert.ok(rules.text.replace(/\s+/g, ' ').includes('Never run `npm run check` before a push'), 'CLAUDE.md forbids it');
  });

  it('points every way into an issue or a pull request at the guide for outside people and their AI tools', () => {
    const guide = 'docs/issues-and-pull-requests.md';
    assert.ok(existsSync(join(ROOT, guide)), `${guide} exists`);
    // The README reaches it through CONTRIBUTING.md, which its Licence line links.
    const entries = [
      'CONTRIBUTING.md',
      'llms.txt',
      '.github/ISSUE_TEMPLATE/bug.yml',
      '.github/ISSUE_TEMPLATE/feature.yml',
      '.github/ISSUE_TEMPLATE/config.yml',
      '.github/pull_request_template.md',
    ];
    assert.deepEqual(entries.filter((path) => !read(path).includes(guide)), []);
  });

  it('asks every fix or feature for each AI CLI verdict in the rules, CONTRIBUTING.md and the skills that start a change', () => {
    const asked = ['CLAUDE.md', 'CONTRIBUTING.md', ...['dev-ship-change', 'dev-add-command', 'dev-add-config-key', 'dev-github-intake'].map((name) => `${SKILLS}/${name}/SKILL.md`)];
    assert.deepEqual(asked.filter((path) => !read(path).includes('dev-every-ai-cli')), []);
    const steps = read(`${SKILLS}/dev-every-ai-cli/SKILL.md`).replace(/\s+/g, ' ');
    for (const rule of ['`needed`', '`covered`', '`n/a`', 'Build it once, behind the host port', '`src/conformance/host`', 'its own task', 'fixed on every host it was `needed` on']) {
      assert.ok(steps.includes(rule), `dev-every-ai-cli says ${rule}`);
    }
  });

  // The steps are the plugin's intake skill (tools/docs/plugin-skills.test.ts holds them); this repo's skill adds only
  // what hinges on teamrig's own repository, so it must point there and keep this repo's extra never-run paths.
  it("has dev-github-intake follow the plugin's intake skill and add this repo's never-run paths", () => {
    const text = read(`${SKILLS}/dev-github-intake/SKILL.md`).replace(/\s+/g, ' ');
    assert.ok(text.includes('[intake skill](../../../plugins/teamrig/skills/intake/SKILL.md)'));
    for (const path of ['`.githooks/`', '`tools/`', '`.github/`', '`.claude/`', '`.claude-plugin/`']) {
      assert.ok(text.includes(path), `dev-github-intake never runs a pull request touching ${path}`);
    }
  });

  it('asks three proofs of a change to how sessions live, in the intake skill, and sends our own changes there', () => {
    const text = read(`${SKILLS}/dev-github-intake/SKILL.md`).replace(/\s+/g, ' ');
    assert.ok(text.includes('## A change to how sessions live'));
    for (const rule of [
      'an outside one or our own',
      '**session start, hooks, restore, reopen, the queue or pane registration**',
      '[regression-check](../../../plugins/teamrig/skills/regression-check/SKILL.md)',
      '**A spec that fails on the old code**',
      '**A many-session run**',
      "never runs on a maintainer's host",
      'a reading that names the assertion `main` fails',
      'run on `main` after the merge and before the release',
    ]) {
      assert.ok(text.includes(rule), `dev-github-intake says ${rule}`);
    }
    assert.ok(read(`${SKILLS}/dev-ship-change/SKILL.md`).includes('(../dev-github-intake/SKILL.md#a-change-to-how-sessions-live)'));
  });

  it("points design issue talk at the intake skill's steps, and CONTRIBUTING.md asks a design for its delivery plan", () => {
    const contributing = read('CONTRIBUTING.md').replace(/\s+/g, ' ');
    assert.ok(contributing.includes('(plugins/teamrig/skills/intake/SKILL.md#a-design-issue)'));
    assert.ok(contributing.includes('a design proposes its delivery plan'), 'CONTRIBUTING.md asks a design for its delivery plan');
  });

  it('has a contributor look for a taker before building, and sends a session to the ship-change steps', () => {
    const contributing = read('CONTRIBUTING.md').replace(/\s+/g, ' ');
    assert.ok(contributing.includes('is taken: talk there, and do not build a second fix'));
    assert.ok(contributing.includes('(plugins/teamrig/skills/ship-change/SKILL.md#first-the-issue-it-answers)'));
    assert.ok(read('docs/issues-and-pull-requests.md').replace(/\s+/g, ' ').includes('Look first whether someone has it'));
  });

  it('gives the still-relevant review step in one wording in the intake skill, the approvals skill and the guide', () => {
    const step =
      'main has not changed the code it touches since it was written, no later change already fixed or replaced it, ' +
      'the behaviour it changes is still wanted, and landing it now undoes no newer work. A stale one is closed or ' +
      're-scoped with a comment saying what changed, never landed as written.';
    const places = ['plugins/teamrig/skills/intake/SKILL.md', 'plugins/teamrig/skills/approvals/SKILL.md', 'plugins/teamrig/skills/teamrig-guide/workflows.md'];
    for (const path of places) {
      const text = read(path).replace(/\s+/g, ' ').replace(/ (\d+\.|-) /g, ' ');
      assert.ok(text.includes(step), `${path} gives the still-relevant step as written`);
    }
  });
});

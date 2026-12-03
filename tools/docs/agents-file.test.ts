import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS_REPO } from '../lib/repo-root.ts';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';
import { AGENTS_FILE, AGENTS_NOTE, RULES_FILE, renderAgentsFile, strayInstructionFiles } from './agents-file.ts';

const CLI = fileURLToPath(new URL('./agents-file-cli.ts', import.meta.url));
const RULES = '# Working on x\n\nThe rules.\n\n| Skill | Use it for |\n| --- | --- |\n| `dev-a` | one job |\n| [`dev-b`](.claude/skills/dev-b/SKILL.md) | linked already |\n';

describe('renderAgentsFile', () => {
  it('puts the note under the title and links each bare skill row to its SKILL.md', () => {
    assert.equal(
      renderAgentsFile(RULES),
      `# Working on x\n\n${AGENTS_NOTE}\nThe rules.\n\n| Skill | Use it for |\n| --- | --- |\n` +
        '| [`dev-a`](.claude/skills/dev-a/SKILL.md) | one job |\n| [`dev-b`](.claude/skills/dev-b/SKILL.md) | linked already |\n',
    );
  });

  it('reads CRLF rules as LF, and links a skill named in a sentence nowhere', () => {
    const drawn = renderAgentsFile('# T\r\nUse `dev-a` here.\r\n');
    assert.equal(drawn, `# T\n\n${AGENTS_NOTE}Use \`dev-a\` here.\n`);
  });

  it('refuses rules with no title line', () => {
    assert.throws(() => renderAgentsFile('no title\n'), /must start with a "# " title line/);
  });
});

describe('the committed AGENTS.md', () => {
  it('is drawn from the committed CLAUDE.md (run `npm run docs:agents` after editing CLAUDE.md)', () => {
    const read = (path: string): string => readFileSync(join(TOOLS_REPO, path), 'utf8').replaceAll('\r\n', '\n');
    assert.equal(read(AGENTS_FILE), renderAgentsFile(read(RULES_FILE)));
  });
});

describe('strayInstructionFiles', () => {
  it('names every AGENTS.md, AGENTS.override.md and GEMINI.md but the root AGENTS.md, in any case', () => {
    const paths = [
      'AGENTS.md',
      'CLAUDE.md',
      'AGENTS.override.md',
      'GEMINI.md',
      'agents.md',
      'src/fixtures/AGENTS.md',
      'docs/agents.override.md',
      'tools/x/Gemini.md',
      'docs/NOT-AGENTS.md',
      'src/agents.md.ts',
    ];
    assert.deepEqual(strayInstructionFiles(paths), [
      'AGENTS.override.md',
      'GEMINI.md',
      'agents.md',
      'src/fixtures/AGENTS.md',
      'docs/agents.override.md',
      'tools/x/Gemini.md',
    ]);
  });

  it('names nothing for a tree with only the root AGENTS.md', () => {
    assert.deepEqual(strayInstructionFiles(['AGENTS.md', 'src/main.ts']), []);
  });
});

describe('the repo tree', () => {
  it('holds no instructions file an AI CLI would load besides the root AGENTS.md drawn from CLAUDE.md', () => {
    const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: TOOLS_REPO,
      encoding: 'utf8',
    });
    const stray = strayInstructionFiles(listed.split('\0').filter((path) => path !== ''));
    assert.deepEqual(stray, [], `move these rules into CLAUDE.md, or rename the file: ${stray.join(', ')}`);
  });
});

describe('agents-file-cli', () => {
  let repo: TempRepo;
  const draw = (args: readonly string[] = []): CliRun => repo.runOutside(CLI, [...args, '--root', repo.dir]);
  beforeEach(() => {
    repo = new TempRepo('agents');
  });
  afterEach(() => repo.remove());

  it('draws AGENTS.md from CLAUDE.md of the --root repo, not the cwd', () => {
    repo.write(RULES_FILE, RULES);
    const result = draw();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `agents: wrote ${AGENTS_FILE}\n`);
    assert.equal(readFileSync(join(repo.dir, AGENTS_FILE), 'utf8'), renderAgentsFile(RULES));
    assert.deepEqual(readdirSync(repo.outside), []);
  });

  it('exits 2 on an unknown option or with no CLAUDE.md, writing nothing', () => {
    const unknown = draw(['--check']);
    assert.equal(unknown.status, 2);
    assert.equal(unknown.stderr, 'agents: unknown option --check (usage: agents-file-cli.ts [--root <repo>])\n');
    const missing = draw();
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /^agents: .*CLAUDE\.md/);
    assert.deepEqual(readdirSync(repo.dir).filter((name) => name === AGENTS_FILE), []);
  });
});

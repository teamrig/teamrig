import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { hostPaths as antigravityPaths } from '../adapters/hosts/antigravity-cli/paths.ts';
import { hostPaths } from '../adapters/hosts/claude-code/paths.ts';
import type { HostSource } from '../composition/host-ports.ts';
import { MEMORY_PLAN_VERSION, WITHHELD, type MemoryPlan } from '../memory/report.ts';
import { NO_MEMORY } from './commands/memory.ts';
import { EXIT } from './runtime.ts';
import { APP, CLAUDE_SESSION, CliHarness, SKILLS_DIR, TEAM, TEAM_HOME, USER_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { NO_PATHS_HOST, SHIPPED_HOST } from '../testing/host.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { promptLine, replyLine, transcript } from '../testing/transcript-lines.ts';

const FOLDER = claudeMemoryFolder();

/** Claude Code's memory folder for the harness's project; it always names one. */
function claudeMemoryFolder(): string {
  const folder = hostPaths({}, process.platform).memoryFolder(USER_HOME, APP);
  if (folder === undefined) {
    throw new Error("Claude Code's paths name no memory folder");
  }
  return folder;
}
const INDEX = join(FOLDER, 'MEMORY.md');
const AT = Date.parse('2030-01-08T09:00:00Z');
/** Antigravity CLI's folders: it keeps no memory folder teamrig can read. */
const ANTIGRAVITY_HOST: HostSource = (given) => ({ ...SHIPPED_HOST(given), paths: antigravityPaths(given.platform) });

/** A kit whose memory folder holds a file a transcript read and one no transcript read, both linked from the index. */
async function kitWithMemory(config = TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.files.write(join(FOLDER, 'read-one.md'), '---\nname: read-one\n---\nThe build needs Node 24.\n');
  await kit.files.write(join(FOLDER, 'never-read.md'), '---\nname: never-read\n---\nThe relay binds 127.0.0.1.\n');
  await kit.files.write(INDEX, '- [Read one](read-one.md) — node\n- [Never read](never-read.md) — relay\n');
  return kit;
}

/** One session in the window whose only tool call reads `read-one.md`. */
function transcripts(): MemoryTranscripts {
  const source = new MemoryTranscripts();
  const lines = [
    promptLine('2030-01-08T08:00:00Z'),
    replyLine({ id: 'm1', at: '2030-01-08T08:01:00Z', usage: { input: 1 }, tools: [{ id: 't1', name: 'Read', path: join(FOLDER, 'read-one.md') }] }),
  ];
  source.set(join(USER_HOME, '.claude', 'projects', 'app', `${CLAUDE_SESSION}.jsonl`), transcript(lines), AT);
  return source;
}

/** A run on this machine's platform, since the host paths join the memory folder with its own separator. */
function runWith(over: RunOptions = {}): RunOptions {
  return { transcripts: transcripts(), platform: process.platform, ...over };
}

function isPlan(value: unknown): value is MemoryPlan {
  return typeof value === 'object' && value !== null && 'version' in value && 'rows' in value && Array.isArray(value.rows);
}

describe('teamrig memory audit', () => {
  it('flags the file no transcript read in the window, not the one a Read call opened', async () => {
    const kit = await kitWithMemory();
    const result = await kit.run(['memory', 'audit'], runWith());
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.equal(result.stdout[0], 'memory: 2 file(s), 1 flagged in the last 14 day(s)');
    assert.ok(result.stdout.includes('  never-read.md  reads 0  stale'), result.stdout.join('\n'));
    assert.ok(!result.stdout.some((line) => line.includes('read-one.md')), result.stdout.join('\n'));
  });

  it('prints the same audit as a version 1 plan with --json', async () => {
    const kit = await kitWithMemory();
    const result = await kit.run(['memory', 'audit', '--json', '--days', '30'], runWith());
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const plan: unknown = JSON.parse(result.stdout.join('\n'));
    assert.ok(isPlan(plan), result.stdout.join('\n'));
    assert.equal(plan.version, MEMORY_PLAN_VERSION);
    assert.equal(plan.folder, FOLDER);
    assert.equal(plan.days, 30);
    assert.equal(plan.files, 2);
    assert.deepEqual(
      plan.rows.map((row) => [row.file, row.findings, row.reads]),
      [['never-read.md', ['stale'], 0]],
    );
  });

  it('refuses a --days that is not a whole number from 1 to 92', async () => {
    const kit = await kitWithMemory();
    for (const days of ['0', '93', 'x', '1.5']) {
      const result = await kit.run(['memory', 'audit', '--days', days], runWith());
      assert.equal(result.code, EXIT.usage, days);
      assert.match(result.stderr.join('\n'), new RegExp(`--days "${days.replace('.', '\\.')}" is not a whole number of days from 1 to 92`));
    }
  });

  it('withholds a file name that matches a secret pattern of the team', async () => {
    const kit = await kitWithMemory({ ...TEAM, register: { secretPatterns: ['hunter-\\d+'] } });
    await kit.files.write(join(FOLDER, 'hunter-42.md'), 'A note.\n');
    const result = await kit.run(['memory', 'audit'], runWith());
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(result.stdout.includes(`  ${WITHHELD}  reads 0  stale, unindexed`), result.stdout.join('\n'));
    assert.ok(!result.stdout.some((line) => line.includes('hunter-42')), result.stdout.join('\n'));
  });

  it('leaves out the index, a file that is not markdown and a folder', async () => {
    const kit = await kitWithMemory();
    await kit.files.write(join(FOLDER, 'notes.txt'), 'Not a memory.\n');
    await kit.files.write(join(FOLDER, 'sub.md', 'inner.md'), 'Inside a folder.\n');
    const result = await kit.run(['memory', 'audit'], runWith());
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.equal(result.stdout[0], 'memory: 2 file(s), 1 flagged in the last 14 day(s)');
  });

  it('flags a file that repeats a line of the team rules or of a skill listing every session already loads', async () => {
    const kit = await kitWithMemory();
    const rule = 'Every pull request names the issue it closes and the tests that prove the change works.';
    const skill = 'Release the kit from a clean tree once the lead approved the head of the release branch.';
    await kit.files.write(join(TEAM_HOME, 'rules.md'), `# Team rules\n${rule}\n`);
    await kit.files.write(join(SKILLS_DIR, 'kit-release', 'SKILL.md'), `---\nname: kit-release\ndescription: ${skill}\n---\nSteps.\n`);
    await kit.files.write(join(FOLDER, 'rule-copy.md'), `---\nname: rule-copy\n---\n${rule}\n`);
    await kit.files.write(join(FOLDER, 'skill-copy.md'), `---\nname: skill-copy\n---\n- kit-release: ${skill}\n`);
    const result = await kit.run(['memory', 'audit'], runWith());
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(result.stdout.includes('  rule-copy.md  reads 0  stale, duplicates-rule, unindexed'), result.stdout.join('\n'));
    assert.ok(result.stdout.includes('  skill-copy.md  reads 0  stale, duplicates-rule, unindexed'), result.stdout.join('\n'));
    assert.ok(result.stdout.includes('  never-read.md  reads 0  stale'), result.stdout.join('\n'));
  });

  it('says there is nothing to audit on an AI CLI whose memory teamrig cannot read, and succeeds', async () => {
    for (const host of [ANTIGRAVITY_HOST, NO_PATHS_HOST]) {
      const kit = await kitWithMemory();
      const result = await kit.run(['memory', 'audit'], runWith({ host }));
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(result.stdout, [NO_MEMORY]);
    }
  });
});

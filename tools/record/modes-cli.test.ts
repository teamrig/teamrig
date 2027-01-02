import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRecord, recordField, stringField } from '../lib/guards.ts';
import { TempRepo, type CliRun } from '../lib/temp-repo.ts';
import { LAUNCH_MODES } from './modes.ts';

const CLI = fileURLToPath(new URL('./modes-cli.ts', import.meta.url));
const VERSION_LINE = '9.8.7 (Claude Code)';
/** Tells the stand-in where Claude Code would keep its projects' transcripts. */
const PROJECTS_ENV = 'FAKE_CLAUDE_PROJECTS';
/** Names the mode whose session the stand-in ends without a tool call. */
const SILENT_ENV = 'FAKE_CLAUDE_SILENT';

/**
 * A stand-in for Claude Code: each turn reads the notes, writes a transcript and sends the recorder script one
 * tool-call input with the turn's mode, `manual` reported as `default`.
 */
const FAKE_CLAUDE = `import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log(${JSON.stringify(VERSION_LINE)});
  process.exit(0);
}
const valueOf = (flag) => args[args.indexOf(flag) + 1];
const mode = valueOf('--permission-mode');
const session = valueOf('--session-id');
const cwd = process.cwd();
readFileSync('notes.txt', 'utf8');
const project = join(process.env.${PROJECTS_ENV}, cwd.replace(/[^A-Za-z0-9]/g, '-'));
const transcript = join(project, session + '.jsonl');
mkdirSync(project, { recursive: true });
writeFileSync(transcript, '{}\\n');
if (process.env.${SILENT_ENV} !== mode) {
  const input = JSON.stringify({
    session_id: session, transcript_path: transcript, cwd, hook_event_name: 'PreToolUse',
    permission_mode: mode === 'manual' ? 'default' : mode, tool_name: 'Read', tool_input: { file_path: join(cwd, 'notes.txt') },
  });
  process.exitCode = spawnSync(process.execPath, [join(valueOf('--plugin-dir'), 'record.cjs')], { input }).status ?? 70;
}
`;

describe('record modes cli', () => {
  let repo: TempRepo;
  let projects: string;
  beforeEach(() => {
    repo = new TempRepo('record-modes-cli');
    repo.write('../outside/fake-claude.mjs', FAKE_CLAUDE);
    projects = join(repo.outside, 'projects');
  });
  afterEach(() => {
    repo.remove();
  });

  function record(silent = ''): CliRun {
    const fake = join(repo.outside, 'fake-claude.mjs');
    return repo.run(CLI, ['--claude', process.execPath, '--claude-arg', fake, '--out', 'fixtures'], { [PROJECTS_ENV]: projects, [SILENT_ENV]: silent });
  }

  it('writes one scrubbed input per mode, prints the word each reports, and leaves the recorded session alone', () => {
    repo.write('fixtures/recording.json', '{}\n');
    repo.write('fixtures/hooks/PreToolUse.json', '[]\n');
    const result = record();
    const out = join(repo.dir, 'fixtures');
    const reports = LAUNCH_MODES.map((mode) => `record-modes: ${mode} reports ${mode === 'manual' ? 'default' : mode}\n`).join('');
    assert.deepEqual(result, { status: 0, stdout: `${reports}record-modes: 6 mode(s) of ${VERSION_LINE} written to ${out}\n`, stderr: '' });
    assert.deepEqual(readdirSync(out).sort(), ['hooks', 'modes.json', 'recording.json']);
    assert.ok(repo.has('fixtures/hooks/PreToolUse.json'));

    const facts: unknown = JSON.parse(readFileSync(join(out, 'modes.json'), 'utf8'));
    assert.ok(isRecord(facts));
    const inputs = recordField(facts, 'inputs') ?? {};
    assert.deepEqual(Object.keys(inputs), [...LAUNCH_MODES]);
    const manual = recordField(inputs, 'manual') ?? {};
    assert.equal(stringField(manual, 'permission_mode'), 'default');
    assert.equal(stringField(manual, 'cwd'), '{{cwd}}');
    assert.deepEqual(recordField(manual, 'tool_input'), { file_path: '{{cwd}}/notes.txt' });
    assert.deepEqual(readdirSync(projects), []);
  });

  it('exits 2 naming the mode whose session made no tool call, and writes nothing', () => {
    const result = record('plan');
    assert.deepEqual(result, { status: 2, stdout: '', stderr: 'record-modes: the plan session sent no PreToolUse input that names a permission mode\n' });
    assert.equal(repo.has('fixtures'), false);
  });
});

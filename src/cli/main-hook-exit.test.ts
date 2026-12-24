import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadClosure } from '../testing/load-closure.ts';

const SRC = fileURLToPath(new URL('..', import.meta.url));
/**
 * What Node loads when it starts the entry, copied in `src`'s layout beside a stand-in `cli/node-main.ts`, which the
 * entry loads only by a dynamic import: the copy follows the entry's imports, the hook client's included (T7567).
 */
const COPIED = loadClosure(fileURLToPath(new URL('./main.ts', import.meta.url)), SRC, (file) => readFileSync(file, 'utf8'));
const DENY = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'no' } } });
/** How long the stand-in's dropped work holds the event loop: past any hook timeout, so only an exit ends the run. */
const HELD_MS = 30_000;
/** When a run that never ends is killed, so the spec fails instead of hanging the suite. */
const KILL_MS = 20_000;

/**
 * A `node-main.ts` whose run prints its answer and returns at once, leaving a live timer behind as a dropped refusal
 * report leaves its pending file I/O; argv's last word is how long that timer holds the loop.
 */
const NODE_MAIN = `export async function runWithNode(argv, entry) {
  setTimeout(() => entry.out.stdout('late'), Number(argv.at(-1)));
  entry.out.stdout(${JSON.stringify(DENY)});
  return { hook: 2, run: 7 }[argv[0]] ?? 0;
}
`;

interface Ended {
  readonly status: number | null;
  readonly stdout: string;
  readonly ms: number;
}

function runCopy(args: readonly string[]): Promise<Ended> {
  const folder = mkdtempSync(join(tmpdir(), 'teamrig-main-exit-'));
  writeFileSync(join(folder, 'package.json'), '{ "type": "module" }\n');
  for (const name of COPIED) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    copyFileSync(join(SRC, name), join(folder, name));
  }
  writeFileSync(join(folder, 'cli', 'node-main.ts'), NODE_MAIN);
  const started = Date.now();
  return new Promise<Ended>((resolve, reject) => {
    const child = spawn(process.execPath, [join(folder, 'cli', 'main.ts'), ...args], { stdio: ['pipe', 'pipe', 'ignore'] });
    const kill = setTimeout(() => child.kill(), KILL_MS);
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (status) => {
      clearTimeout(kill);
      resolve({ status, stdout, ms: Date.now() - started });
    });
    // The stand-in never reads its input, so it can end before this write reaches the pipe (macOS CI, T6697): a
    // closed pipe is no failure of the run, any other error is.
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') {
        reject(error);
      }
    });
    child.stdin.end('{}');
  }).finally(() => rmSync(folder, { recursive: true, force: true }));
}

describe('main.ts: a hook process ends with its answer (T2971), a run with its program', () => {
  it('ends a hook run once it answered, though dropped work still holds the event loop', async () => {
    const ended = await runCopy(['hook', 'prompt-refuse', String(HELD_MS)]);
    assert.equal(ended.stdout, `${DENY}\n`);
    assert.equal(ended.status, 2);
    assert.ok(ended.ms < KILL_MS, `ended by the kill at ${ended.ms} ms`);
  });

  it("ends teamrig run with its program's code, though the pseudo-terminal's package still holds the event loop", async () => {
    const ended = await runCopy(['run', '--', 'ai-cli', String(HELD_MS)]);
    assert.equal(ended.stdout, `${DENY}\n`);
    assert.equal(ended.status, 7);
    assert.ok(ended.ms < KILL_MS, `ended by the kill at ${ended.ms} ms`);
  });

  it('lets any other command run to the end of its work', async () => {
    const ended = await runCopy(['list', '200']);
    assert.equal(ended.stdout, `${DENY}\nlate\n`);
    assert.equal(ended.status, 0);
  });
});

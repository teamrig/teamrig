import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runLines, withBlock } from './hook-block.ts';
import { nodeShellProbe, posixShellEnvironment } from '../testing/posix-shell.ts';
import type { HookLine } from './hook-lines.ts';

const MESSAGE: HookLine = { hook: 'commit-msg', command: 'secrets', sub: 'message', line: 'teamrig secrets message "$1" || exit 1' };
const PUSHED: HookLine = { hook: 'pre-push', command: 'secrets', sub: 'pushed', line: 'teamrig secrets pushed "$1" || exit 1', readsStdin: true };

/** The environment sh runs in: git runs every hook through sh, which Git for Windows ships beside git. */
const SHELL_ENV = posixShellEnvironment(process.env, nodeShellProbe);

const ZERO = '0'.repeat(40);
const REFS = [`refs/heads/a ${'a'.repeat(40)} refs/heads/a ${ZERO}`, `refs/heads/b ${'b'.repeat(40)} refs/heads/b ${'c'.repeat(40)}`];

/** A stand-in `teamrig` on PATH that logs its words and what it read on stdin, one file each. */
const FAKE_TEAMRIG = '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$HOOK_LOG/words"\ncat >> "$HOOK_LOG/stdin"\n';

interface HookRun {
  /** Each line of words the stand-in `teamrig` was called with. */
  readonly words: readonly string[];
  /** What the stand-in read on its stdin. */
  readonly stdin: string;
  /** What the script's own lines wrote to `$HOOK_LOG/script`. */
  readonly script: string;
}

async function readOr(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return '';
  }
}

/** Runs the hook script with the block added, as git would: by sh, with git's arguments and stdin. */
async function runHook(script: string, hookLines: readonly HookLine[], args: readonly string[], stdin: string): Promise<HookRun> {
  const added = withBlock(script, hookLines);
  assert.equal(added.kind, 'changed');
  if (added.kind !== 'changed') throw new Error('unreachable');
  return runScript(added.text, args, stdin);
}

/** Runs `text` as a hook script, as git would: by sh, with git's arguments and stdin. */
async function runScript(text: string, args: readonly string[], stdin: string): Promise<HookRun> {
  const dir = await mkdtemp(join(tmpdir(), 'hook-block-sh-'));
  try {
    const bin = join(dir, 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'teamrig'), FAKE_TEAMRIG);
    await chmod(join(bin, 'teamrig'), 0o755);
    const hook = join(dir, 'hook');
    await writeFile(hook, text);
    assert.ok(SHELL_ENV !== undefined, 'sh runs here, as git runs hooks with it');
    // Windows names the variable Path; one key, in whatever case it has, keeps a second PATH from shadowing it.
    const pathKey = Object.keys(SHELL_ENV).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
    const env = { ...SHELL_ENV, [pathKey]: `${bin}${delimiter}${SHELL_ENV[pathKey] ?? ''}`, HOOK_LOG: dir.replaceAll('\\', '/') };
    const ran = spawnSync('sh', [hook.replaceAll('\\', '/'), ...args], { env, input: stdin, encoding: 'utf8', windowsHide: true });
    assert.equal(ran.error, undefined);
    const words = (await readOr(join(dir, 'words'))).split('\n').filter((line) => line !== '');
    return { words, stdin: await readOr(join(dir, 'stdin')), script: await readOr(join(dir, 'script')) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('the hook block run by sh (T7055)', () => {
  it("hands pre-push's ref lines to the scan and back to the script's own read loop, as git's pre-push.sample reads them", async () => {
    const sample = '#!/bin/sh\nwhile read local_ref local_oid remote_ref remote_oid\ndo\n\techo "$local_ref $local_oid $remote_ref $remote_oid" >> "$HOOK_LOG/script"\ndone\nexit 0\n';
    const run = await runHook(sample, [PUSHED], ['origin', 'https://example.invalid/r.git'], `${REFS.join('\n')}\n`);
    assert.deepEqual(run.words, ['secrets pushed origin']);
    assert.equal(run.stdin, `${REFS.join('\n')}\n`);
    assert.equal(run.script, `${REFS.join('\n')}\n`);
  });

  it("hands the ref lines to the scan and to the person's own loop when PENDING's lines are pasted after the #! line (T7055 F1)", async () => {
    const loop = 'while read local_ref local_oid remote_ref remote_oid\ndo\n\techo "$local_ref $local_oid $remote_ref $remote_oid" >> "$HOOK_LOG/script"\ndone\nexit 0\n';
    const pasted = `#!/bin/sh\n${runLines(PUSHED).join('\n')}\n${loop}`;
    const run = await runScript(pasted, ['origin', 'url'], `${REFS.join('\n')}\n`);
    assert.deepEqual(run.words, ['secrets pushed origin']);
    assert.equal(run.stdin, `${REFS.join('\n')}\n`);
    assert.equal(run.script, `${REFS.join('\n')}\n`);
  });

  it('gives the script an empty stdin back when git wrote none', async () => {
    const sample = '#!/bin/sh\nwhile read local_ref rest\ndo\n\techo "line $local_ref" >> "$HOOK_LOG/script"\ndone\nexit 0\n';
    const run = await runHook(sample, [PUSHED], ['origin', 'url'], '');
    assert.deepEqual(run.words, ['secrets pushed origin']);
    assert.equal(run.script, '');
  });

  it("runs with git's own first argument whatever the script does after it: a branch's exit, a here-document, shift or set --", async () => {
    const shapes = [
      '#!/bin/sh\nif [ -n "$1" ]; then\nexit 0\nfi\n',
      '#!/bin/sh\ncat <<EOF > /dev/null\nexit codes:\nEOF\nexit 0\n',
      '#!/bin/sh\nshift\nexit 0\n',
      '#!/bin/sh\nset -- other\nexit 0\n',
    ];
    for (const shape of shapes) {
      const run = await runHook(shape, [MESSAGE], ['.git/COMMIT_EDITMSG'], '');
      assert.deepEqual(run.words, ['secrets message .git/COMMIT_EDITMSG'], shape);
    }
  });
});

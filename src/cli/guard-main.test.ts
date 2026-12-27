import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGuard, type GuardHost } from './guard-runner.ts';
import { threadGuardLoad } from './guard-thread.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const GUARD_MAIN = join(HERE, 'guard-main.ts');
const DENY = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' } });
const FORCE_PUSH = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push --force origin main' } });
/** The limit a copy runs with when its spec waits for the limit, so a hang ends the spec in half a second, not 12. */
const HANG_LIMIT_MS = 500;
/**
 * The limit a copy runs with when its spec waits for an answer, a crash or an exit: just under the kill time, since
 * such a copy ends at its outcome and the longer limit costs no time. The limit counts the guard thread's load too,
 * which took past 0.5 s on a loaded host (T2433) and past 5 s on one running many queued gates, where a copy ending
 * with exit 1 took 16.6 s (#1505). The real CLI's specs run in-process with no limit instead: loading the whole CLI
 * took 26.7 s beside a ship's suite, 12.9 to 16.9 s in queued gates (T2867) and 46.4 s beside parallel push gates
 * (T6874).
 */
const ANSWER_LIMIT_MS = 45_000;
/**
 * The limits a run that lingers after its answer is tried at, shortest first: that spec waits for the limit itself, so
 * it takes a longer one only when the host gave no answer within the shorter.
 */
const LINGER_LIMITS_MS = [5_000, 15_000, 45_000];
/**
 * When a run that never ends is killed, so a guard the runner cannot stop fails its spec instead of hanging it. It
 * counts the copy's start too: in a ship run's coverage pass beside another ship's suite, copies that crash at once
 * took 15 to 19 s to end, and a spinning one was killed at 20 s with nothing on stderr, its 0.5 s limit not yet fired
 * (T2433).
 */
const KILL_MS = 60_000;
/** The modules the entry runs on, copied beside it as they are. */
const COPIED = ['guard-main.ts', 'guard-host.ts', 'guard-thread.ts', 'guard-thread-messages.ts', 'guard-worker.ts'];

interface Ended {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly ms: number;
}

/**
 * Whether a write to the child's stdin failed only because the child had already closed its end: EPIPE, or EOF where
 * Windows reports a pipe broken that way. A copy that fails to load exits before it reads its input (T5928).
 */
function isClosedPipe(error: Error): boolean {
  return 'code' in error && (error.code === 'EPIPE' || error.code === 'EOF');
}

function run(script: string, args: readonly string[], input: string, env: NodeJS.ProcessEnv = process.env): Promise<Ended> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = setTimeout(() => child.kill(), KILL_MS);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    // The child's exit is the outcome a spec reads; a write it never read is no failure of the run.
    child.stdin.on('error', (error: Error) => {
      if (!isClosedPipe(error)) {
        reject(error);
      }
    });
    child.on('close', (status) => {
      clearTimeout(kill);
      resolve({ status, stdout, stderr, ms: Date.now() - started });
    });
    child.stdin.end(input);
  });
}

/** What a copy runs: the guard hook, that hook's input and the environment. */
interface CopyRun {
  readonly args: readonly string[];
  readonly input: string;
  readonly env: NodeJS.ProcessEnv;
  /** The slow-hook recorder beside the copy; without one, the entry's import of it fails. */
  readonly slowHook?: string;
}

const PUSH_GUARD_RUN: CopyRun = { args: ['hook', 'push-guard'], input: FORCE_PUSH, env: process.env };

/** Runs a guard hook (`hook push-guard` by default) through copies of the entry and the runner beside a stand-in `node-main.ts`. */
async function throughCopy(nodeMain: string, limitMs = ANSWER_LIMIT_MS, how: CopyRun = PUSH_GUARD_RUN): Promise<Ended> {
  const folder = mkdtempSync(join(tmpdir(), 'teamrig-guard-main-'));
  try {
    const runner = readFileSync(join(HERE, 'guard-runner.ts'), 'utf8');
    const limit = `export const GUARD_LIMIT_MS = ${limitMs};`;
    const shortened = runner.replace(/^export const GUARD_LIMIT_MS = 12_000;$/m, limit);
    assert.ok(shortened.includes(limit), 'guard-runner.ts declares GUARD_LIMIT_MS = 12_000');
    writeFileSync(join(folder, 'package.json'), '{ "type": "module" }\n');
    for (const name of COPIED) {
      copyFileSync(join(HERE, name), join(folder, name));
    }
    writeFileSync(join(folder, 'guard-runner.ts'), shortened);
    writeFileSync(join(folder, 'node-main.ts'), nodeMain);
    if (how.slowHook !== undefined) {
      writeFileSync(join(folder, 'slow-hook.ts'), how.slowHook);
    }
    return await run(join(folder, 'guard-main.ts'), how.args, how.input, how.env);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Runs a copy that lingers after its answer at each of LINGER_LIMITS_MS in turn, until one gives its answer in time;
 * the last run is returned as it ended.
 */
async function lingeringCopy(nodeMain: string): Promise<Ended> {
  let ended: Ended | undefined;
  for (const limitMs of LINGER_LIMITS_MS) {
    ended = await throughCopy(nodeMain, limitMs);
    if (!/gave no answer within /.test(ended.stderr)) {
      return ended;
    }
  }
  assert.ok(ended !== undefined);
  return ended;
}

function assertBlocked(ended: Ended, why: RegExp): void {
  assert.equal(ended.status, 2, ended.stderr);
  assert.equal(ended.stdout, '');
  assert.match(ended.stderr, /teamrig blocked this call: its push-guard guard /);
  assert.match(ended.stderr, why);
}

describe('the spec runner', () => {
  it('reads the exit of a child that ends before it reads its input, never the failed write (T5928)', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'teamrig-guard-main-'));
    try {
      const script = join(folder, 'exits.mjs');
      writeFileSync(script, 'process.exit(3);\n');
      // Far past a pipe's buffer, so the write is still pending when the child exits.
      const ended = await run(script, [], 'x'.repeat(8 * 1024 * 1024));
      assert.equal(ended.status, 3, ended.stderr);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('guard-main, on broken copies of the CLI', () => {
  it('blocks a CLI with a syntax error, a throw on load, a missing module or no runWithNode', async () => {
    assertBlocked(await throughCopy('export const runWithNode = (;\n'), /could not load \(/);
    assertBlocked(await throughCopy("throw new Error('broken on load');\nexport async function runWithNode() { return 0; }\n"), /could not load \(broken on load\)/);
    assertBlocked(await throughCopy("import './gone.ts';\nexport async function runWithNode() { return 0; }\n"), /could not load \(Cannot find module/);
    assertBlocked(await throughCopy('export const other = 1;\n'), /crashed \(main is not a function\)/);
  });

  it('blocks a run that hangs with work pending at the limit, and one with nothing left to do at once', async () => {
    const pending = await throughCopy('export function runWithNode() { setInterval(() => {}, 1000); return new Promise(() => {}); }\n', HANG_LIMIT_MS);
    assertBlocked(pending, /gave no answer within 0\.5 s/);
    assert.ok(pending.ms >= 450, `${pending.ms} ms`);
    assertBlocked(await throughCopy('export function runWithNode() { return new Promise(() => {}); }\n'), /crashed \(its thread ended with exit 0 before it answered\)/);
  });

  it('blocks synchronous work that never yields, in the run or while the CLI loads, at the limit (T2433)', async () => {
    const spinning = await throughCopy('export function runWithNode() { for (;;) {} }\n', HANG_LIMIT_MS);
    assertBlocked(spinning, /gave no answer within 0\.5 s/);
    assert.ok(spinning.ms < KILL_MS, `${spinning.ms} ms`);
    assertBlocked(await throughCopy('for (;;) {}\nexport async function runWithNode() { return 0; }\n', HANG_LIMIT_MS), /gave no answer within 0\.5 s/);
  });

  it('blocks a guard thread that ends itself before it answers', async () => {
    assertBlocked(await throughCopy('export function runWithNode() { process.exit(0); }\n'), /crashed \(its thread ended with exit 0 before it answered\)/);
  });

  it('blocks a throw or a rejection nobody handles', async () => {
    assertBlocked(await throughCopy("export function runWithNode() { setTimeout(() => { throw new Error('late throw'); }, 10); return new Promise(() => {}); }\n"), /crashed \(late throw\)/);
    assertBlocked(await throughCopy("export function runWithNode() { void Promise.reject(new Error('stray')); return new Promise(() => {}); }\n"), /crashed \(stray\)/);
  });

  it('blocks an answer that is not JSON and a failed exit, keeping what the CLI wrote to stderr', async () => {
    assertBlocked(await throughCopy("export async function runWithNode(argv, entry) { entry.out.stdout('garbled'); return 0; }\n"), /printed something other than its JSON answer \("garbled"\)/);
    const failed = await throughCopy("export async function runWithNode(argv, entry) { entry.out.stderr('FAILED the register is locked'); return 1; }\n");
    assertBlocked(failed, /ended with exit 1/);
    assert.match(failed.stderr, /^FAILED the register is locked\n/);
  });

  it('passes a JSON answer or none on with exit 0, and ends a run that lingers after its answer at the limit', async () => {
    const deny = await throughCopy(`export async function runWithNode(argv, entry) { entry.out.stdout(${JSON.stringify(DENY)}); return 0; }\n`);
    assert.deepEqual([deny.status, deny.stdout, deny.stderr], [0, `${DENY}\n`, '']);
    const quiet = await throughCopy('export async function runWithNode() { return 0; }\n');
    assert.deepEqual([quiet.status, quiet.stdout, quiet.stderr], [0, '', '']);
    const lingering = await lingeringCopy(`export async function runWithNode(argv, entry) { setInterval(() => {}, 1000); entry.out.stdout(${JSON.stringify(DENY)}); return 0; }\n`);
    assert.deepEqual([lingering.status, lingering.stdout], [0, `${DENY}\n`]);
  });

  it('reads a CLI that takes 6 s to load as its own exit, not as no answer (#1505)', async () => {
    const slow = await throughCopy("Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6_000);\nexport async function runWithNode(argv, entry) { entry.out.stderr('FAILED slow to load'); return 1; }\n");
    assertBlocked(slow, /ended with exit 1/);
    assert.match(slow.stderr, /^FAILED slow to load\n/);
  });
});

describe('guard-main, beside its slow-hook recorder (T8047)', () => {
  /** A guard that denies a second after its CLI loaded, so the entry has loaded the recorder by its exit. */
  const DENIES = `export async function runWithNode(argv, entry) {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  entry.out.stdout(${JSON.stringify(DENY)});
  return 0;
}
`;

  it("arms it with the guard's line, clock and process, whose exit it hears", async () => {
    const slowHook = `import { writeSync } from 'node:fs';
export function watchSlowHook(argv, deps) {
  deps.process.on('exit', () => writeSync(2, [...argv, deps.process.pid === process.pid, deps.clock.now() > 0].join(' ')));
}
`;
    const ended = await throughCopy(DENIES, ANSWER_LIMIT_MS, { ...PUSH_GUARD_RUN, slowHook });
    assert.deepEqual([ended.status, ended.stdout, ended.stderr], [0, `${DENY}\n`, 'hook push-guard true true']);
  });

  it('gives the same answer when it is missing, broken or throws', async () => {
    const broken = ['export const watchSlowHook = (;\n', "throw new Error('broken on load');\n", "export function watchSlowHook() { throw new Error('broken'); }\n"];
    const runs: readonly CopyRun[] = [PUSH_GUARD_RUN, ...broken.map((slowHook) => ({ ...PUSH_GUARD_RUN, slowHook }))];
    for (const ended of await Promise.all(runs.map((how) => throughCopy(DENIES, ANSWER_LIMIT_MS, how)))) {
      assert.deepEqual([ended.status, ended.stdout, ended.stderr], [0, `${DENY}\n`, '']);
    }
  });
});

/** The keys `inTempHome` points at its temp team; a guard thread reads them from this process's environment. */
const TEAM_KEYS = ['TEAMRIG_HOME', 'TEAMRIG_TEAM'] as const;

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

/**
 * Runs `args` through runGuard in this process, as guard-main.ts wires it but on a host whose limit never fires and
 * whose writes and exit are kept, with `env`'s team keys set while the guard thread starts and runs.
 */
async function inProcess(args: readonly string[], input: string, env: NodeJS.ProcessEnv): Promise<Ended> {
  const started = Date.now();
  const saved = TEAM_KEYS.map((key) => [key, process.env[key]] as const);
  let stdout = '';
  let stderr = '';
  let status: number | null = null;
  const host: GuardHost = {
    onFatal: () => undefined,
    startLimit: () => ({ release: () => undefined }),
    now: () => 0,
    write: (text) => {
      stdout += text;
    },
    writeError: (text) => {
      stderr += text;
    },
    exit: (code) => {
      status = code;
    },
    setExitCode: (code) => {
      status = code;
    },
    readStdin: () => Promise.resolve(input),
    askServe: () => Promise.resolve({ kind: 'fallback', reason: 'no-record' }),
  };
  for (const key of TEAM_KEYS) {
    setEnv(key, env[key]);
  }
  try {
    await runGuard(args, join(HERE, 'main.ts'), threadGuardLoad(new URL('./guard-worker.ts', import.meta.url)), host);
  } finally {
    for (const [key, value] of saved) {
      setEnv(key, value);
    }
  }
  return { status, stdout, stderr, ms: Date.now() - started };
}

describe('guard-main, on the real CLI', () => {

  /**
   * Runs `start` in a fixed team in an empty kit home, which keeps the run off any team pointer above the temp folder
   * on the test machine; `config`, when given, is that team's config.json.
   */
  async function inTempHome(start: (env: NodeJS.ProcessEnv) => Promise<Ended>, config?: object): Promise<Ended> {
    const home = mkdtempSync(join(tmpdir(), 'teamrig-guard-main-home-'));
    try {
      if (config !== undefined) {
        mkdirSync(join(home, 'teams', 'app'), { recursive: true });
        writeFileSync(join(home, 'teams', 'app', 'config.json'), JSON.stringify(config));
      }
      return await start({ ...process.env, TEAMRIG_HOME: home, TEAMRIG_TEAM: 'app' });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  /**
   * Runs the real CLI as the entry does, the runner loading it on guard-worker.ts's thread, but in this process with a
   * limit that never fires: a copy at any limit failed on a host loaded by parallel push gates, where the answer took
   * 46.4 s (T6874). The 12 s limit itself is proven by the copies that hang or spin, and the entry as a process by the
   * spec run from its own path.
   */
  function realCli(args: readonly string[], input: string, config?: object): Promise<Ended> {
    return inTempHome((env) => inProcess(args, input, env), config);
  }

  /** Runs guard-main.ts from its own path at the real limit, so the coverage gate sees the file and its host's writes. */
  function fromOwnPath(args: readonly string[], input: string): Promise<Ended> {
    return inTempHome((env) => run(GUARD_MAIN, args, input, env));
  }

  it("passes the push guard's deny on", async () => {
    const ended = await realCli(['hook', 'push-guard'], FORCE_PUSH);
    assert.equal(ended.status, 0, ended.stderr);
    assert.match(ended.stdout, /"permissionDecision":"deny"/);
  });

  it('blocks a force push run from its own path at the real limit: by the deny, or by exit 2 on a host too loaded to answer in time (T2867)', async () => {
    const ended = await fromOwnPath(['hook', 'push-guard'], FORCE_PUSH);
    const denied = ended.status === 0 && /"permissionDecision":"deny"/.test(ended.stdout);
    const timedOut = ended.status === 2 && ended.stdout === '' && /gave no answer within 12 s/.test(ended.stderr);
    assert.ok(denied || timedOut, `status ${String(ended.status)}: ${ended.stdout}${ended.stderr}`);
  });

  it('blocks the call when the host a guard line names is refused or unknown, so a team config mistake never turns the guards off (T5270 C3)', async () => {
    const unlisted = await realCli(['hook', 'push-guard', '--host', 'codex-cli'], FORCE_PUSH, { sessions: ['lead'], roles: { lead: 'lead' }, hosts: ['claude-code'] });
    assert.equal(unlisted.status, 2, unlisted.stderr);
    assert.equal(unlisted.stdout, '');
    assert.match(unlisted.stderr, /^REFUSED --host codex-cli is not one of the team's hosts \(claude-code\)/);
    const unknown = await realCli(['hook', 'push-guard', '--host', 'no-such-host'], FORCE_PUSH);
    assert.equal(unknown.status, 2, unknown.stderr);
    assert.equal(unknown.stdout, '');
    assert.match(unknown.stderr, /--host no-such-host names no host teamrig ships/);
    assert.match(unknown.stderr, /teamrig blocked this call: its push-guard guard ended with exit 64/);
  });

  it('blocks a hook that is no guard before it loads the CLI, an unknown one or a plain hook (T3069)', async () => {
    for (const name of ['no-such-guard', 'slash-command']) {
      const ended = await fromOwnPath(['hook', name], FORCE_PUSH);
      assert.equal(ended.status, 2, name);
      assert.equal(ended.stdout, '', name);
      assert.match(ended.stderr, /the guard entry runs only `hook <name>`/, name);
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { GUARD_LIMIT_MS, guardLimitMs, guardSubject, isHookArgv, judgeGuard, runGuard, type GuardHost, type GuardMain } from './guard-runner.ts';
import type { HookAsk } from '../serve/hook-client.ts';
import { EXIT, type ExitCode } from './runtime.ts';
import type { NodeEntry } from './node-main.ts';

const DENY = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' } });
const ARGV = ['hook', 'push-guard'];
const SCRIPT = '/kit/dist/cli/main.js';

/** The process as the runner sees it: what it wrote, how it ended, and the time limit and fatal listener to fire. */
class FakeHost implements GuardHost {
  readonly written: string[] = [];
  readonly errors: string[] = [];
  readonly exits: number[] = [];
  exitCode: number | undefined;
  /** Every limit started, in order: the line's own first, then each the team config shortened it to. */
  readonly limits: { readonly ms: number; readonly fire: () => void; released: boolean }[] = [];
  nowMs = 1_000;
  failWrites = false;
  private fatal: ((cause: unknown) => void) | undefined;

  readonly onFatal = (listener: (cause: unknown) => void): void => {
    this.fatal = listener;
  };

  readonly startLimit = (ms: number, fire: () => void): { readonly release: () => void } => {
    const limit = { ms, fire, released: false };
    this.limits.push(limit);
    return { release: () => (limit.released = true) };
  };

  readonly now = (): number => this.nowMs;

  readonly write = (text: string): void => {
    if (this.failWrites) {
      throw new Error('EAGAIN: resource temporarily unavailable, write');
    }
    this.written.push(text);
  };

  readonly writeError = (text: string): void => {
    this.errors.push(text);
  };

  /** What a host given its blocks as a reply reads; the default host has none, so exit 2 is its block. */
  reply: ((event: string, reason: string) => string) | undefined;

  readonly blockReply = (_argv: readonly string[], event: string, reason: string): string | undefined => this.reply?.(event, reason);

  readonly exit = (code: number): void => {
    this.exits.push(code);
  };

  readonly setExitCode = (code: number): void => {
    this.exitCode = code;
  };

  stdinReads = 0;
  readonly asks: { readonly argv: readonly string[]; readonly stdin: string }[] = [];
  /** What the service answers; the default is no service running. */
  served: () => Promise<HookAsk> = () => Promise.resolve({ kind: 'fallback', reason: 'no-record' });

  readonly readStdin = (): Promise<string> => {
    this.stdinReads += 1;
    return Promise.resolve('{"tool_name":"Bash"}');
  };

  readonly askServe = (argv: readonly string[], stdin: string): Promise<HookAsk> => {
    this.asks.push({ argv, stdin });
    return this.served();
  };

  crash(cause: unknown): void {
    this.fatal?.(cause);
  }

  /** The line's own limit, as started. */
  get limitMs(): number | undefined {
    return this.limits[0]?.ms;
  }

  /** Whether every limit started was released. */
  get released(): boolean {
    return this.limits.length > 0 && this.limits.every((limit) => limit.released);
  }

  /** Fires the limit started at `index`: 0 is the line's own. */
  timeOut(index = 0): void {
    this.limits[index]?.fire();
  }
}

/** A CLI run that prints `stdout` and `stderr` lines, then ends with `code`; it records what it was given. */
function answering(code: ExitCode, stdout: readonly string[] = [], stderr: readonly string[] = []): { readonly main: GuardMain; readonly calls: { argv: readonly string[]; entry: NodeEntry }[] } {
  const calls: { argv: readonly string[]; entry: NodeEntry }[] = [];
  const main: GuardMain = async (argv, entry) => {
    calls.push({ argv, entry });
    stdout.forEach((line) => entry.out.stdout(line));
    stderr.forEach((line) => entry.out.stderr(line));
    return code;
  };
  return { main, calls };
}

/** A CLI run that never ends. */
const HANGING: GuardMain = () => new Promise<ExitCode>(() => undefined);

describe('judgeGuard', () => {
  it('passes on an empty answer and a JSON object, each with exit 0', () => {
    assert.deepEqual(judgeGuard('push-guard guard', { kind: 'answered', code: 0, stdout: [] }), { exitCode: 0, stdout: '', stderr: '' });
    assert.deepEqual(judgeGuard('push-guard guard', { kind: 'answered', code: 0, stdout: [''] }), { exitCode: 0, stdout: '', stderr: '' });
    assert.deepEqual(judgeGuard('push-guard guard', { kind: 'answered', code: 0, stdout: [DENY] }), { exitCode: 0, stdout: `${DENY}\n`, stderr: '' });
  });

  it("keeps a guard's own block, moving what it printed to stderr, where Claude Code shows it", () => {
    assert.deepEqual(judgeGuard('exec-guard guard', { kind: 'answered', code: EXIT.refused, stdout: ['REFUSED not yours'] }), { exitCode: 2, stdout: '', stderr: 'REFUSED not yours\n' });
    assert.deepEqual(judgeGuard('exec-guard guard', { kind: 'answered', code: EXIT.refused, stdout: [] }), { exitCode: 2, stdout: '', stderr: '' });
  });

  it('blocks on any other exit, naming the guard, the exit and the fix', () => {
    for (const code of [EXIT.failed, EXIT.usage, EXIT.printed]) {
      const verdict = judgeGuard('secret-guard guard', { kind: 'answered', code, stdout: [DENY] });
      assert.equal(verdict.exitCode, 2);
      assert.equal(verdict.stdout, '');
      assert.match(verdict.stderr, new RegExp(`^teamrig blocked this call: its secret-guard guard ended with exit ${code}, and a guard that cannot answer must not let a call through\\. Fix: update the teamrig plugin and restart the session; if that does not clear it, tell your lead\\.\\n$`));
    }
  });

  it('blocks on an answer that is not one JSON object, quoting at most 200 characters of it', () => {
    for (const stdout of [['garbled'], ['[1]'], ['null'], ['"deny"'], [DENY, DENY], [`${DENY} trailing`]]) {
      const verdict = judgeGuard('cold-send guard', { kind: 'answered', code: 0, stdout });
      assert.equal(verdict.exitCode, 2, stdout.join('|'));
      assert.match(verdict.stderr, /its cold-send guard printed something other than its JSON answer \(/);
    }
    const long = judgeGuard('cold-send guard', { kind: 'answered', code: 0, stdout: ['x'.repeat(500)] });
    assert.ok(long.stderr.includes(`("${'x'.repeat(200)}")`));
    assert.ok(!long.stderr.includes('x'.repeat(201)));
  });

  it('blocks a guard that could not load or crashed, with the first line of the cause', () => {
    const load = judgeGuard('package-guard guard', { kind: 'load-failed', cause: new SyntaxError("Unexpected token ';'\n    at line 3") });
    assert.equal(load.exitCode, 2);
    assert.match(load.stderr, /its package-guard guard could not load \(Unexpected token ';'\), and/);
    assert.ok(!load.stderr.includes('at line 3'));
    assert.match(judgeGuard('helper-gate guard', { kind: 'crashed', cause: 'a thrown string' }).stderr, /its helper-gate guard crashed \(a thrown string\), and/);
  });

  it('blocks a guard that gave no answer in time, and says to retry', () => {
    const verdict = judgeGuard('picker-guard guard', { kind: 'timed-out', limitMs: 12_000 });
    assert.equal(verdict.exitCode, 2);
    assert.match(verdict.stderr, /its picker-guard guard gave no answer within 12 s, .* Fix: retry the call; if every call times out/);
  });
});

describe('runGuard', () => {
  it("runs the CLI with the argv, the entry script and the hook's input, passes its answer on and lets the process end on its own", async () => {
    const host = new FakeHost();
    const run = answering(EXIT.ok, [DENY], ['a note']);
    await runGuard(ARGV, SCRIPT, async () => run.main, host);
    assert.deepEqual(run.calls.map(({ argv, entry }) => [argv, entry.script]), [[ARGV, SCRIPT]]);
    assert.deepEqual(await Promise.all(run.calls.map(({ entry }) => entry.readStdin())), ['{"tool_name":"Bash"}']);
    assert.deepEqual(host.written, [`${DENY}\n`]);
    assert.deepEqual(host.errors, ['a note\n']);
    assert.equal(host.exitCode, 0);
    assert.deepEqual(host.exits, []);
    assert.equal(host.limitMs, GUARD_LIMIT_MS);
    assert.equal(host.released, true);
  });

  it("passes the service's answer on, judged as an in-process one, and never loads the CLI", async () => {
    const host = new FakeHost();
    host.served = () => Promise.resolve({ kind: 'answered', stdout: `${DENY}\n`, stderr: 'a note\n', exitCode: 0 });
    await runGuard(ARGV, SCRIPT, () => Promise.reject(new Error('loaded the CLI')), host);
    assert.deepEqual(host.asks, [{ argv: ARGV, stdin: '{"tool_name":"Bash"}' }]);
    assert.deepEqual(host.written, [`${DENY}\n`]);
    assert.deepEqual(host.errors, ['a note\n']);
    assert.equal(host.exitCode, 0);
    assert.deepEqual(host.exits, []);
    assert.equal(host.released, true);
  });

  it("blocks a service's answer that is not the guard's JSON, as it would an in-process one", async () => {
    for (const [stdout, exitCode] of [['garbled\n', 0], [`${DENY}\n`, EXIT.failed]] as const) {
      const host = new FakeHost();
      host.served = () => Promise.resolve({ kind: 'answered', stdout, stderr: '', exitCode });
      await runGuard(ARGV, SCRIPT, () => Promise.reject(new Error('loaded the CLI')), host);
      assert.equal(host.exitCode, 2, stdout);
      assert.deepEqual(host.written, []);
      assert.match(host.errors.join(''), /^teamrig blocked this call: its push-guard guard /);
    }
  });

  it("keeps a service's empty answer and a guard's own block", async () => {
    const empty = new FakeHost();
    empty.served = () => Promise.resolve({ kind: 'answered', stdout: '', stderr: '', exitCode: 0 });
    await runGuard(ARGV, SCRIPT, () => Promise.reject(new Error('loaded the CLI')), empty);
    assert.deepEqual([empty.exitCode, empty.written, empty.errors], [0, [], []]);
    const refused = new FakeHost();
    refused.served = () => Promise.resolve({ kind: 'answered', stdout: 'REFUSED not yours\n', stderr: '', exitCode: EXIT.refused });
    await runGuard(ARGV, SCRIPT, () => Promise.reject(new Error('loaded the CLI')), refused);
    assert.deepEqual([refused.exitCode, refused.written, refused.errors], [2, [], ['REFUSED not yours\n']]);
  });

  it('runs in-process on a fallback or a throwing ask, reading stdin once', async () => {
    const asks: readonly (() => Promise<HookAsk>)[] = [() => Promise.resolve({ kind: 'fallback', reason: 'unsigned' }), () => Promise.reject(new Error('client failed to load'))];
    for (const served of asks) {
      const host = new FakeHost();
      host.served = served;
      const run = answering(EXIT.ok, [DENY]);
      await runGuard(ARGV, SCRIPT, async () => run.main, host);
      assert.deepEqual(await Promise.all(run.calls.map(({ entry }) => entry.readStdin())), ['{"tool_name":"Bash"}']);
      assert.equal(host.stdinReads, 1);
      assert.deepEqual(host.written, [`${DENY}\n`]);
      assert.equal(host.exitCode, 0);
    }
  });

  it('asks nothing for an argv the entry refuses', async () => {
    const host = new FakeHost();
    await runGuard(['roles', 'grant'], SCRIPT, () => Promise.reject(new Error('loaded the CLI')), host);
    assert.deepEqual([host.asks, host.stdinReads, host.exits], [[], 0, [2]]);
  });

  it('blocks when the CLI cannot load, without running anything', async () => {
    const host = new FakeHost();
    await runGuard(ARGV, SCRIPT, () => Promise.reject(new Error("Cannot find module './hook.js'")), host);
    assert.deepEqual(host.exits, [2]);
    assert.deepEqual(host.written, []);
    assert.match(host.errors.join(''), /its push-guard guard could not load \(Cannot find module '\.\/hook\.js'\)/);
  });

  it('blocks when the run rejects', async () => {
    const host = new FakeHost();
    await runGuard(ARGV, SCRIPT, async () => () => Promise.reject(new TypeError('main is not a function')), host);
    assert.deepEqual(host.exits, [2]);
    assert.match(host.errors.join(''), /crashed \(main is not a function\)/);
  });

  it('blocks a run that outlives the limit, and an answer after that changes nothing', async () => {
    const host = new FakeHost();
    let finish: (code: ExitCode) => void = () => undefined;
    const late: GuardMain = (_argv, entry) =>
      new Promise<ExitCode>((resolve) => {
        finish = (code) => {
          entry.out.stdout(DENY);
          resolve(code);
        };
      });
    const running = runGuard(ARGV, SCRIPT, async () => late, host, 500);
    await setImmediate();
    assert.equal(host.limitMs, 500);
    host.timeOut();
    assert.deepEqual(host.exits, [2]);
    assert.match(host.errors.join(''), /gave no answer within 0\.5 s/);
    finish(EXIT.ok);
    await running;
    assert.deepEqual(host.written, []);
    assert.equal(host.exitCode, 2);
    assert.equal(host.errors.length, 1);
  });

  it('blocks on an uncaught exception or rejection before the answer', async () => {
    const host = new FakeHost();
    void runGuard(ARGV, SCRIPT, async () => HANGING, host);
    await setImmediate();
    host.crash(new Error('late throw'));
    assert.deepEqual(host.exits, [2]);
    assert.match(host.errors.join(''), /crashed \(late throw\)/);
  });

  it('keeps a given answer when the process crashes or lingers after it: it ends with the answer\'s code', async () => {
    const host = new FakeHost();
    await runGuard(ARGV, SCRIPT, async () => answering(EXIT.ok, [DENY]).main, host);
    host.crash(new Error('a stray rejection'));
    host.timeOut();
    assert.deepEqual(host.exits, [0, 0]);
    assert.deepEqual(host.written, [`${DENY}\n`]);
    assert.deepEqual(host.errors, []);
  });

  it('blocks when the answer cannot be written', async () => {
    const host = new FakeHost();
    host.failWrites = true;
    await runGuard(ARGV, SCRIPT, async () => answering(EXIT.ok, [DENY]).main, host);
    assert.deepEqual(host.exits, [2]);
    assert.equal(host.exitCode, undefined);
    assert.match(host.errors.join(''), /crashed \(EAGAIN/);
  });

  describe('for a host given its blocks as a printed reply', () => {
    const replying = (): FakeHost => {
      const host = new FakeHost();
      host.reply = (event, reason) => JSON.stringify({ event, reason });
      return host;
    };
    const readOne = (host: FakeHost): unknown => {
      assert.equal(host.written.length, 1);
      return JSON.parse(host.written.join(''));
    };

    it("writes the guard's own block as the reply, ends 0 and keeps the reason on stderr", async () => {
      const host = replying();
      await runGuard(ARGV, SCRIPT, async () => answering(EXIT.refused, ['not on main']).main, host);
      assert.deepEqual(readOne(host), { event: 'PreToolUse', reason: 'not on main' });
      assert.deepEqual([host.exitCode, host.exits, host.errors], [0, [], ['not on main\n']]);
    });

    it('gives a block with no words a reason, and takes the event its line names', async () => {
      const host = replying();
      await runGuard([...ARGV, '--host-event', 'BeforeTool'], SCRIPT, async () => answering(EXIT.refused, []).main, host);
      assert.deepEqual(readOne(host), { event: 'BeforeTool', reason: 'teamrig blocked this call' });
    });

    it('writes the reply once for a load failure, a time-out, a crash and a wrong argv', async () => {
      const failed = replying();
      await runGuard(ARGV, SCRIPT, () => Promise.reject(new Error('no module')), failed);
      const late = replying();
      const run = runGuard(ARGV, SCRIPT, () => new Promise<GuardMain>(() => undefined), late);
      await setImmediate();
      late.timeOut();
      late.crash(new Error('after the end'));
      void run;
      const wrong = replying();
      await runGuard(['roles', 'grant'], SCRIPT, async () => answering(EXIT.ok).main, wrong);
      for (const [host, said] of [[failed, /could not load/], [late, /gave no answer/], [wrong, /the guard entry runs only/]] as const) {
        assert.match(JSON.stringify(readOne(host)), said);
        assert.ok(host.exits.length > 0 && host.exits.every((code) => code === 0));
      }
    });

    it('ends 2 when the reply cannot be written', async () => {
      const host = replying();
      host.failWrites = true;
      await runGuard(ARGV, SCRIPT, async () => answering(EXIT.refused, ['no']).main, host);
      assert.deepEqual([host.exitCode, host.exits, host.written], [2, [], []]);
    });

    it('writes no reply for a call that passes', async () => {
      const host = replying();
      await runGuard(ARGV, SCRIPT, async () => answering(EXIT.ok).main, host);
      assert.deepEqual([host.exitCode, host.written], [0, []]);
    });
  });

  it('blocks any argv but `hook <name>` before it loads the CLI, so the entry runs no other command (T3069)', async () => {
    for (const argv of [[], ['hook'], ['roles', 'grant', 'github', '--holder', 'alpha'], ['hook', 'push-guard', 'extra'], ['owner', 'next', 'T1'], ['hook', '--help'], ['hook', 'Push_Guard'], ['hook', 'slash-command'], ['hook', 'route-allow'], ['hook', 'guards'], ['hook', 'guards', 'push-guard', 'roles']]) {
      const host = new FakeHost();
      let loads = 0;
      const load = async (): Promise<GuardMain> => {
        loads += 1;
        return answering(EXIT.ok).main;
      };
      await runGuard(argv, SCRIPT, load, host);
      assert.equal(loads, 0, argv.join(' '));
      assert.deepEqual(host.exits, [2], argv.join(' '));
      assert.deepEqual(host.written, []);
      assert.match(host.errors.join(''), /the guard entry runs only `hook <name>`/);
    }
  });

  it('reads `hook <name>` as a hook run only for a guard hook (T3069)', () => {
    assert.equal(isHookArgv(['hook', 'service-role-guard']), true);
    assert.equal(isHookArgv(['hook', 'push-guard', '--x']), false);
    assert.equal(isHookArgv(['hook', 'slash-command']), false);
    assert.equal(isHookArgv(['hook', 'session-start']), false);
  });

  it('reads a guard hook with the event a host wrote after it, and nothing else beside it (T4752)', () => {
    assert.equal(isHookArgv(['hook', 'push-guard', '--host-event', 'PreToolUse']), true);
    assert.equal(isHookArgv(['hook', 'session-start', '--host-event', 'SessionStart']), false, 'not a guard hook');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host-event']), false, 'no event');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host-event', 'Pre ToolUse']), false, 'not one word');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host-event', 'x; rm']), false, 'not letters');
    assert.equal(isHookArgv(['hook', 'push-guard', '--session', 'PreToolUse']), false, 'another flag');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host-event', 'PreToolUse', 'roles']), false, 'a word after it');
  });

  it('reads a guard hook with the host its line names, and the host event beside it, each once (T4752)', () => {
    assert.equal(isHookArgv(['hook', 'push-guard', '--host', 'claude-code']), true);
    assert.equal(isHookArgv(['hook', 'push-guard', '--host', 'antigravity-cli', '--host-event', 'PreToolUse']), true);
    assert.equal(isHookArgv(['hook', 'push-guard', '--host-event', 'PreToolUse', '--host', 'antigravity-cli']), true, 'either order');
    assert.equal(isHookArgv(['hook', 'session-start', '--host', 'claude-code']), false, 'not a guard hook');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host']), false, 'no id');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host', 'Claude-Code']), false, 'not lowercase');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host', 'claude code']), false, 'not one word');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host', '--session']), false, 'a flag as the id');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host', 'a', '--host', 'b']), false, 'twice');
    assert.equal(isHookArgv(['hook', 'push-guard', '--host', 'claude-code', 'roles']), false, 'a word after it');
  });

  it('reads `hook guards <name> ...` as one run of the set guards it names, each once, before its flags (T5553)', () => {
    assert.equal(isHookArgv(['hook', 'guards', 'push-guard']), true);
    assert.equal(isHookArgv(['hook', 'guards', 'push-guard', 'secret-guard', 'service-role-guard', '--host', 'claude-code']), true);
    assert.equal(isHookArgv(['hook', 'guards', 'push-guard', '--host-event', 'PreToolUse', '--host', 'antigravity-cli']), true);
    assert.equal(isHookArgv(['hook', 'guards']), false, 'no guard');
    assert.equal(isHookArgv(['hook', 'guards', '--host', 'claude-code']), false, 'flags but no guard');
    assert.equal(isHookArgv(['hook', 'guards', 'push-guard', 'push-guard']), false, 'twice');
    assert.equal(isHookArgv(['hook', 'guards', 'push-guard', 'cold-send']), false, 'a guard that runs alone');
    assert.equal(isHookArgv(['hook', 'guards', 'push-guard', 'session-start']), false, 'no guard at all');
    assert.equal(isHookArgv(['hook', 'guards', 'push-guard', '--host', 'claude-code', 'secret-guard']), false, 'a guard after the flags');
    assert.equal(isHookArgv(['hook', 'guards', 'push-guard', '--session', 'x']), false, 'another flag');
  });

  it('names one guard, or every guard of a set, in the line that blocks a call (T5553)', () => {
    assert.equal(guardSubject(['hook', 'push-guard', '--host', 'claude-code']), 'push-guard guard');
    assert.equal(guardSubject(['hook', 'guards', 'push-guard']), 'guards push-guard');
    assert.equal(guardSubject(['hook', 'guards', 'push-guard', 'secret-guard', 'exec-guard', '--host', 'claude-code']), 'guards push-guard, secret-guard and exec-guard');
  });

  it('runs a set of guards on one load of the CLI, and blocks naming each when it gives no answer (T5553)', async () => {
    const argv = ['hook', 'guards', 'push-guard', 'secret-guard', '--host', 'claude-code'];
    let loads = 0;
    const answered = new FakeHost();
    const run = answering(EXIT.ok, [DENY]);
    await runGuard(argv, SCRIPT, async () => {
      loads += 1;
      return run.main;
    }, answered);
    assert.equal(loads, 1);
    assert.deepEqual(run.calls.map((call) => call.argv), [argv]);
    assert.deepEqual(answered.written, [`${DENY}\n`]);

    const hung = new FakeHost();
    void runGuard(argv, SCRIPT, async () => HANGING, hung);
    await setImmediate();
    hung.timeOut();
    assert.deepEqual(hung.exits, [2]);
    assert.match(hung.errors.join(''), /its guards push-guard and secret-guard gave no answer within 12 s/);
  });

  it('runs a guard hook whose line names its host (T4752)', async () => {
    const host = new FakeHost();
    await runGuard(['hook', 'push-guard', '--host', 'claude-code'], SCRIPT, async () => answering(EXIT.ok, [DENY]).main, host);
    assert.deepEqual(host.written, [`${DENY}
`]);
    assert.deepEqual(host.errors, []);
  });

  it('reads `--answer-within <seconds>` beside the other flags, in any order, once and as whole seconds (T7817)', () => {
    assert.equal(isHookArgv(['hook', 'push-guard', '--answer-within', '90']), true);
    assert.equal(isHookArgv(['hook', 'guards', 'push-guard', 'secret-guard', '--host', 'claude-code', '--answer-within', '90']), true, 'last, as hooks.json writes it');
    assert.equal(isHookArgv(['hook', 'push-guard', '--answer-within', '90', '--host', 'codex-cli', '--host-event', 'PreToolUse']), true, 'first, as a setup file writes it');
    assert.equal(isHookArgv(['hook', 'push-guard', '--answer-within', '90', '--answer-within', '5']), false, 'twice');
    assert.equal(isHookArgv(['hook', 'session-start', '--answer-within', '90']), false, 'not a guard hook');
    for (const seconds of [[], ['0'], ['-1'], ['1.5'], ['090'], ['1000'], ['9e1'], ['90s'], [''], ['--host']]) {
      assert.equal(isHookArgv(['hook', 'push-guard', '--answer-within', ...seconds]), false, JSON.stringify(seconds));
    }
  });

  it("gives a line its own limit, and a line without one, as an earlier setup's file holds, the 12 s it had (T7817)", () => {
    assert.equal(guardLimitMs(['hook', 'push-guard', '--host', 'codex-cli']), GUARD_LIMIT_MS);
    assert.equal(GUARD_LIMIT_MS, 12_000);
    assert.equal(guardLimitMs(['hook', 'push-guard', '--host', 'claude-code', '--answer-within', '90']), 90_000);
    assert.equal(guardLimitMs(['hook', 'push-guard', '--answer-within', '999999']), GUARD_LIMIT_MS, 'a refused value never lengthens it');
  });

  it("holds the run to the line's own limit, still blocks at its end, and names it (T7817)", async () => {
    const host = new FakeHost();
    void runGuard(['hook', 'push-guard', '--host', 'claude-code', '--answer-within', '90'], SCRIPT, async () => HANGING, host);
    await setImmediate();
    assert.equal(host.limitMs, 90_000);
    host.timeOut();
    assert.deepEqual(host.exits, [2]);
    assert.match(host.errors.join(''), /its push-guard guard gave no answer within 90 s/);
  });

  it('keeps `--answer-within` from the service and the CLI, wherever the line holds it (T7817)', async () => {
    const plain = ['hook', 'guards', 'push-guard', 'secret-guard', '--host', 'codex-cli'];
    for (const argv of [[...plain, '--answer-within', '90'], [...plain.slice(0, 4), '--answer-within', '90', ...plain.slice(4)]]) {
      const host = new FakeHost();
      const run = answering(EXIT.ok, [DENY]);
      await runGuard(argv, SCRIPT, async () => run.main, host);
      assert.deepEqual(host.asks.map((ask) => ask.argv), [plain]);
      assert.deepEqual(run.calls.map((call) => call.argv), [plain]);
      assert.deepEqual([host.written, host.errors, host.exitCode], [[`${DENY}\n`], [], 0]);
    }
  });
});

/** The line hooks.json runs, with its own 90 s limit. */
const LONG_LINE = ['hook', 'push-guard', '--host', 'claude-code', '--answer-within', '90'];

/** A run that has read its config, telling `limits` in turn, and then hangs or gives `answer`. */
function configured(limits: readonly number[], answer?: ExitCode): GuardMain {
  return async (argv, entry) => {
    limits.forEach((ms) => entry.guardLimit?.(ms));
    return answer ?? HANGING(argv, entry);
  };
}

describe("runGuard, on a team config's answer limit (T7817)", () => {
  it('blocks at the shorter limit, counted from the start of the run, and names it', async () => {
    const host = new FakeHost();
    void runGuard(LONG_LINE, SCRIPT, async () => {
      host.nowMs += 4_000;
      return configured([20_000]);
    }, host);
    await setImmediate();
    assert.deepEqual(host.limits.map((limit) => limit.ms), [90_000, 16_000], 'the 4 s the config took to read count');
    assert.deepEqual(host.exits, []);
    host.timeOut(1);
    assert.deepEqual(host.exits, [2]);
    assert.match(host.errors.join(''), /its push-guard guard gave no answer within 20 s/);
  });

  it('blocks at once when that limit had passed before the config was read', async () => {
    const host = new FakeHost();
    void runGuard(LONG_LINE, SCRIPT, async () => {
      host.nowMs += 30_000;
      return configured([20_000]);
    }, host);
    await setImmediate();
    assert.deepEqual(host.limits.map((limit) => limit.ms), [90_000, 0]);
  });

  it("never lengthens the line's own limit, and starts one timer for a set whose guards each read the config", async () => {
    for (const [line, told, started] of [
      [ARGV, [90_000, 12_000], [12_000]],
      [LONG_LINE, [90_000], [90_000]],
      [LONG_LINE, [20_000, 20_000, 30_000], [90_000, 20_000]],
      [LONG_LINE, [20_000, 10_000], [90_000, 20_000, 10_000]],
    ] as const) {
      const host = new FakeHost();
      void runGuard(line, SCRIPT, async () => configured(told), host);
      await setImmediate();
      assert.deepEqual(host.limits.map((limit) => limit.ms), started, told.join(' '));
      host.timeOut();
      assert.deepEqual(host.exits, [2], "the line's own limit still blocks");
    }
  });

  it('releases every limit with the answer, and a shorter one that fires after it changes nothing', async () => {
    const host = new FakeHost();
    let late: ((ms: number) => void) | undefined;
    await runGuard(LONG_LINE, SCRIPT, async () => async (argv, entry) => {
      late = entry.guardLimit;
      return configured([20_000], EXIT.ok)(argv, entry);
    }, host);
    assert.equal(host.exitCode, 0);
    assert.ok(host.released);
    host.timeOut(1);
    late?.(5_000);
    assert.equal(host.limits.length, 2, 'a limit told after the answer starts no timer');
    assert.deepEqual([host.exits, host.errors], [[], []], "work after the answer keeps the line's own limit");
  });
});

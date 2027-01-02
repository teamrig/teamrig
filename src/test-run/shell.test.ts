import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endOf } from '../core/shell-end.ts';
import { CpuGate } from '../delivery/cpu.ts';
import { LIST_TRIES, nodeTreeKill, openWindowsSweep, type HeldProcess, type SweepOpener, type TreeKill } from '../delivery/tree-kill.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { commandLine, hasLineStarting, nodeShellRunner, termFirst, unrunnableReason, type GroupSignal } from './shell.ts';

const DIR = mkdtempSync(join(tmpdir(), 'teamrig-shell-'));
const ENV = { ...process.env, TEAMRIG_PROBE: 'probe value' };

after(() => rmSync(DIR, { recursive: true, force: true }));

/** A Node script in the temp folder, and the command line that runs it on this platform. */
function script(name: string, source: string): string {
  const path = join(DIR, name);
  writeFileSync(path, source);
  return commandLine([process.execPath, path], process.platform);
}

describe('commandLine', () => {
  it('runs one word as the command line itself', () => {
    assert.equal(commandLine(['npm run build && npm test'], 'linux'), 'npm run build && npm test');
    assert.equal(commandLine(['npm run build && npm test'], 'win32'), 'npm run build && npm test');
  });

  it('quotes each of several words a POSIX shell would read, so a glob is not expanded', () => {
    assert.equal(commandLine(['node', '--test', 'src/**/*.test.ts'], 'linux'), "node --test 'src/**/*.test.ts'");
    assert.equal(commandLine(['echo', "it's", 'a b', '$HOME', ''], 'darwin'), "echo 'it'\\''s' 'a b' '$HOME' ''");
    assert.equal(commandLine(['FOO=1', 'npx', 'jest', '--runInBand', 'a.test.ts:12'], 'linux'), 'FOO=1 npx jest --runInBand a.test.ts:12');
  });

  it('double-quotes each of several words cmd.exe would read, and leaves globs for the program', () => {
    assert.equal(commandLine(['node', '--test', 'src/**/*.test.ts'], 'win32'), 'node --test src/**/*.test.ts');
    assert.equal(commandLine(['C:\\Program Files\\nodejs\\node.exe', 'a&b', 'say "hi"', '50%', ''], 'win32'), '"C:\\Program Files\\nodejs\\node.exe" "a&b" "say \\"hi\\"" "50%" ""');
  });
});

describe('unrunnableReason', () => {
  it('refuses a blank command on every platform', () => {
    for (const platform of ['linux', 'win32'] as const) {
      for (const words of [[''], [' '], ['\n', '\t']]) {
        assert.match(unrunnableReason(words, platform) ?? '', /^the command after -- is empty/u);
      }
    }
  });

  it('refuses a word with a line break on Windows, where cmd.exe stops reading at it', () => {
    for (const words of [['bash', '-c', '\necho ran'], ['bash', '-c', 'echo one\necho two'], ['node -e "1"\r\nnode -e "2"']]) {
      assert.match(unrunnableReason(words, 'win32') ?? '', /line break, and cmd\.exe/u);
    }
  });

  it('lets a POSIX shell run a quoted line break, and Windows a command on one line', () => {
    assert.equal(unrunnableReason(['bash', '-c', '\necho ran'], 'linux'), undefined);
    assert.equal(unrunnableReason(['bash', '-c', 'echo ran'], 'win32'), undefined);
    assert.equal(unrunnableReason(['npm', 'test', ''], 'win32'), undefined);
  });

  it('refuses a word that is only &&, || or ;, which would reach the first program quoted, with the one-word hint (#661)', () => {
    for (const platform of ['linux', 'win32'] as const) {
      for (const operator of ['&&', '||', ';']) {
        const reason = unrunnableReason(['npm', 'run', 'build', operator, 'npm', 'test'], platform) ?? '';
        assert.ok(reason.startsWith(`the word "${operator}" of the command is a shell operator`), reason);
        assert.ok(reason.endsWith(`pass the whole chain as one quoted word: -- "npm run build ${operator} npm test"`), reason);
      }
    }
  });

  it('runs the chain as one word, and a word that holds an operator among other text, as today', () => {
    for (const platform of ['linux', 'win32'] as const) {
      assert.equal(unrunnableReason(['npm run build && npm test'], platform), undefined);
      assert.equal(unrunnableReason(['node', 'tool.js', 'a;b', '--x=&&', '||y'], platform), undefined);
      assert.equal(unrunnableReason([';'], platform), undefined);
    }
  });
});

describe('nodeShellRunner', () => {
  const shell = nodeShellRunner();

  it('keeps stdout and stderr together, each stream in the order it was written', async () => {
    const command = script(
      'order.mjs',
      "const wait = () => new Promise((done) => setTimeout(done, 40));\nprocess.stdout.write('one\\n'); await wait();\nprocess.stderr.write('two\\n'); await wait();\nprocess.stdout.write('three é\\n');\n",
    );
    const { end, output } = await shell.run({ command, cwd: DIR, env: ENV, idleMs: 0 });
    assert.deepEqual(end, { kind: 'exited', code: 0 });
    // stdout and stderr are two pipes, read as each one's reads fire: a parent starved past the child's gaps may
    // read both stdout writes before the stderr one, so only each stream's own order is certain.
    const lines = output.split('\n');
    assert.deepEqual([...lines].sort(), ['', 'one', 'three é', 'two']);
    assert.deepEqual(lines.filter((line) => line !== 'two'), ['one', 'three é', '']);
  });

  it('reports a failing exit code with what was printed', async () => {
    const command = script('fail.mjs', "console.error('broke');\nprocess.exitCode = 3;\n");
    assert.deepEqual(await shell.run({ command, cwd: DIR, env: ENV, idleMs: 0 }), { end: { kind: 'exited', code: 3 }, output: 'broke\n' });
  });

  it('runs in the folder and environment given, with stdin already at its end', async () => {
    const command = script(
      'where.mjs',
      "let input = '';\nprocess.stdin.on('data', (chunk) => { input += chunk; });\nprocess.stdin.on('end', () => console.log(JSON.stringify({ cwd: process.cwd(), probe: process.env.TEAMRIG_PROBE, input })));\n",
    );
    const { end, output } = await shell.run({ command, cwd: DIR, env: ENV, idleMs: 0 });
    assert.deepEqual(end, { kind: 'exited', code: 0 });
    assert.deepEqual(JSON.parse(output), { cwd: realpathSync(DIR), probe: 'probe value', input: '' });
  });

  it('hands each piece of output to onOutput as it arrives, all of it in order', async () => {
    const command = script('pieces.mjs', "process.stdout.write('one\\n');\nsetTimeout(() => process.stderr.write('two\\n'), 40);\n");
    const pieces: string[] = [];
    const result = await shell.run({ command, cwd: DIR, env: ENV, idleMs: 0, onOutput: (chunk) => pieces.push(chunk) });
    assert.equal(pieces.join(''), 'one\ntwo\n');
    assert.equal(result.output, 'one\ntwo\n');
    assert.equal(result.heldOpen, undefined);
  });

  it('ends a grace after the command exits while a process it started holds the output, with the command end (#719)', async () => {
    // The command prints, starts a child that keeps stdout and stderr open for 20 s, then exits 3 a while later,
    // printing the time it exits at. The child is detached: on Windows a child that is not dies with its parent's job
    // object, and never holds the pipe.
    const command = script(
      'orphan.mjs',
      "import { spawn } from 'node:child_process';\nconsole.log('before');\n" +
        "spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref();\n" +
        // As long as a slow start on a loaded host: a bound counted from the run's start would fail here (T6898).
        'setTimeout(() => { console.log(`exit ${Date.now()}`); process.exitCode = 3; }, 4_100);\n',
    );
    // The orphan outlives the test and keeps its working folder busy; on Windows that folder cannot be removed
    // until it exits, so it runs in the system temp folder, not in DIR, which after() removes.
    const result = await nodeShellRunner({ graceMs: 200 }).run({ command, cwd: tmpdir(), env: ENV, idleMs: 0 });
    const ended = Date.now();
    const exited = /^exit (\d+)$/mu.exec(result.output)?.[1];
    assert.ok(exited !== undefined, `no exit time in ${JSON.stringify(result.output)}`);
    // Counted from the command's own exit, so host load before it cannot fail the spec; heldOpen says the grace,
    // not the orphan letting go 20 s on, ended the run.
    assert.ok(ended - Number(exited) < 10_000, `ended ${ended - Number(exited)} ms after the command exited, not when the grace ran out`);
    assert.deepEqual(result, { end: { kind: 'exited', code: 3 }, output: `before\nexit ${exited}\n`, heldOpen: true });
  });

  it('rejects when the command cannot start, such as in a missing folder', async () => {
    await assert.rejects(shell.run({ command: 'node --version', cwd: join(DIR, 'missing'), env: ENV, idleMs: 0 }), /ENOENT/);
  });
});

describe('nodeShellRunner idle stop (#1532)', () => {
  // A host with CPU to spare, so the silence limit is not stretched.
  const calm = new CpuGate(new FakeHostCpu(80), new FakeClock().sleep, { heavyIdleCpuPct: 25, allCoreKinds: [] });
  const kill = nodeTreeKill(process.platform);

  /** Whether a process id still names a live process; one this user may not signal is alive too. */
  function alive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
    }
  }

  /** Waits up to `ms` for the process to be gone (its new parent reaps it), and says whether it is. */
  async function gone(pid: number, ms: number): Promise<boolean> {
    for (let waited = 0; waited < ms; waited += 50) {
      if (!alive(pid)) {
        return true;
      }
      await new Promise((done) => setTimeout(done, 50));
    }
    return !alive(pid);
  }

  /** A command that starts a process, prints `command <pid>` and `grandchild <pid>` at once, and never ends; nor does that process. */
  const hanging = (): string =>
    script(
      'hang.mjs',
      "import { spawn } from 'node:child_process';\nconst child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\nprocess.stdout.write(`command ${process.pid}\\ngrandchild ${child.pid}\\n`);\nsetInterval(() => {}, 1000);\n",
    );

  it('stops a command that prints once and never ends, with the process it started, keeping what it printed', async () => {
    const command = hanging();
    // The silence clock starts at spawn: a loaded host may take seconds to start node, so the first output gets a
    // load-tolerant window, as in the coverage gate's own spec; the silence after it still ends the run.
    const idleMs = 10_000;
    const { end, output } = await nodeShellRunner({ kill, cpu: calm }).run({ command, cwd: DIR, env: ENV, idleMs });
    assert.deepEqual(end, { kind: 'idle', silentMs: idleMs });
    const pid = Number(/grandchild (\d+)/.exec(output)?.[1]);
    assert.ok(pid > 0, output);
    assert.equal(await gone(pid, 5_000), true, 'the process the command started is ended with it');
  });

  // POSIX ends the process group and lists nothing.
  if (process.platform === 'win32') {
    it('ends what the stopped command started when the host lists its processes only after its shell is gone (T7848)', async () => {
      const lateLists: SweepOpener = () => {
        const real = openWindowsSweep();
        let failing = LIST_TRIES;
        return {
          host: {
            list: () => (failing-- > 0 ? Promise.resolve(undefined) : real.host.list()),
            kill: (targets) => real.host.kill(targets),
            now: () => real.host.now(),
          },
          close: () => real.close(),
        };
      };
      const idleMs = 10_000;
      const { end, output } = await nodeShellRunner({ kill: nodeTreeKill('win32', lateLists), cpu: calm }).run({ command: hanging(), cwd: DIR, env: ENV, idleMs });
      assert.deepEqual(end, { kind: 'idle', silentMs: idleMs });
      const pids = [...output.matchAll(/(?:command|grandchild) (\d+)/g)].map((match) => Number(match[1]));
      assert.equal(pids.length, 2, output);
      const left: number[] = [];
      for (const pid of pids) {
        if (!(await gone(pid, 5_000))) {
          left.push(pid);
          process.kill(pid);
        }
      }
      assert.deepEqual(left, [], 'the command and the process it started are ended with its shell');
    });
  }

  it('times nothing before a line opening with idleFrom, then stops a command silent after it (a queued run waiting its turn)', async () => {
    // The step's label as printed differs from the one the caller computed (cmd.exe expands %NAME% in it), and a line
    // naming the start text mid-line is no start: only the line's opening counts.
    const command = script(
      'queued.mjs',
      "process.stdout.write('waiting for the host lock (held by: running: build api)\\n');\nsetTimeout(() => { process.stdout.write('2030-01-08 12:00:00 UTC running: test: npm run x C:\\\\Users\\\\me (killed after 45m)\\n'); setInterval(() => {}, 1000); }, 2500);\n",
    );
    const idleMs = 1_000;
    const { end, output } = await nodeShellRunner({ kill, cpu: calm }).run({ command, cwd: DIR, env: ENV, idleMs, idleFrom: 'running: ' });
    assert.ok(output.includes('UTC running: test: npm run x'), `the wait past idleMs is not taken for a hang: ${output}`);
    assert.deepEqual(end, { kind: 'idle', silentMs: idleMs });
  });

  it('finds a line opening with the start text, past a log stamp, and never one naming it mid-line', () => {
    assert.equal(hasLineStarting('waiting\n2030-01-08 10:00:02 UTC running: test: npm test\n', 'running: '), true);
    assert.equal(hasLineStarting('10:00:02 UTC running: x', 'running: '), true);
    assert.equal(hasLineStarting('running: x\r\n', 'running: '), true);
    assert.equal(hasLineStarting('2030-01-08 10:00:02 UTC waiting (held by: running: build api)\n', 'running: '), false);
    assert.equal(hasLineStarting('', 'running: '), false);
  });

  it('never stops a silent command when idleMs is 0', async () => {
    const command = script('quiet.mjs', 'setTimeout(() => { process.exitCode = 4; }, 300);\n');
    assert.deepEqual(await nodeShellRunner({ kill, cpu: calm }).run({ command, cwd: DIR, env: ENV, idleMs: 0 }), { end: { kind: 'exited', code: 4 }, output: '' });
  });

  it('ends the command group when this process is ended on POSIX, listens for nothing on Windows, and stops listening once the run ends', async () => {
    const signals = new EventEmitter();
    const listening = (): number[] => ['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => signals.listenerCount(signal));
    const command = script('wait.mjs', "process.stdout.write('ready\\n');\nsetInterval(() => {}, 1000);\n");
    const grouped = process.platform !== 'win32';
    // Windows runs the command in the console's own group, which Ctrl-C reaches with no help: the runner listens for
    // nothing there, so the idle stop ends this run instead.
    const run = nodeShellRunner({ kill, cpu: calm, signals }).run({ command, cwd: DIR, env: ENV, idleMs: grouped ? 0 : 3_000 });
    // The listeners go on as the run starts, before its first wait.
    assert.deepEqual(listening(), grouped ? [1, 1, 1] : [0, 0, 0]);
    if (grouped) {
      await new Promise((done) => setTimeout(done, 200));
      signals.emit('SIGTERM');
    }
    const { end } = await run;
    assert.deepEqual(end, grouped ? { kind: 'signal', signal: 'SIGTERM' } : { kind: 'idle', silentMs: 3_000 });
    assert.deepEqual(listening(), [0, 0, 0]);
  });

  /** A program that runs a step as `teamrig queue` does: the real step runner, its step a group of its own, stopped on a signal. */
  const queueing = (pidFile: string): string =>
    script(
      'queueing.mjs',
      `import { nodeStepRunner } from ${JSON.stringify(new URL('../delivery/steps.ts', import.meta.url).href)};
import { stopOnSignal } from ${JSON.stringify(new URL('../core/ending-signals.ts', import.meta.url).href)};
const onSignal = stopOnSignal(process, process.platform);
process.stdout.write('running: test\\n');
const end = await nodeStepRunner(process.platform).run({ command: ${JSON.stringify(`sleep 600 & echo $! > '${pidFile}'; wait`)}, cwd: process.cwd(), env: process.env, timeoutMs: 600_000, stop: onSignal.stop });
process.exitCode = end.kind === 'stopped' ? 1 : 0;
`,
    );

  it('runs the POSIX group stop on any OS through its ports: SIGTERM to the group, then the kill once the grace is over', async () => {
    const signals = new EventEmitter();
    const sent: Array<NodeJS.Signals | 0> = [];
    const killed: Array<number | undefined> = [];
    // The group still answers, so the grace runs out; the real kill then ends the command, on every OS.
    const groupSignal: GroupSignal = (_pid, signal) => void sent.push(signal);
    const command = script('posix-stop.mjs', "process.stdout.write('ready\\n');\nsetInterval(() => {}, 1000);\n");
    const runner = nodeShellRunner({
      platform: 'linux',
      cpu: calm,
      signals,
      groupSignal,
      termGraceMs: 150,
      kill: async (held, startedMs) => {
        killed.push(held.pid);
        await kill(held, startedMs);
      },
    });
    const run = runner.run({ command, cwd: DIR, env: ENV, idleMs: 0 });
    assert.deepEqual(['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => signals.listenerCount(signal)), [1, 1, 1]);
    await new Promise((done) => setTimeout(done, 200));
    signals.emit('SIGTERM');
    await run;
    assert.equal(sent[0], 'SIGTERM');
    assert.ok(sent.length > 1 && sent.slice(1).every((signal) => signal === 0), `looked at the group during the grace: ${sent.join(',')}`);
    assert.equal(killed.length, 1);
    assert.ok(Number(killed[0]) > 0);
    assert.deepEqual(['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => signals.listenerCount(signal)), [0, 0, 0]);
  });

  // A Windows step runs in no process group of its own, so these two run the real group signals on POSIX only.
  if (process.platform !== 'win32') {
    it('ends a queued step with the run, though the step runs in a process group of its own', async () => {
      const pidFile = join(DIR, 'queued-step.pid');
      const idleMs = 10_000;
      const { end } = await nodeShellRunner({ cpu: calm }).run({ command: queueing(pidFile), cwd: DIR, env: ENV, idleMs });
      assert.deepEqual(end, { kind: 'idle', silentMs: idleMs });
      const pid = Number(readFileSync(pidFile, 'utf8'));
      assert.ok(pid > 0);
      assert.equal(await gone(pid, 5_000), true, "the queued step's own process is ended with the run");
    });

    it('kills a group that ignores SIGTERM once the grace is over', async () => {
      const command = script('stubborn.mjs', "process.on('SIGTERM', () => {});\nprocess.stdout.write(`pid ${process.pid}\\n`);\nsetInterval(() => {}, 1000);\n");
      const idleMs = 10_000;
      const { end, output } = await nodeShellRunner({ cpu: calm, termGraceMs: 300 }).run({ command, cwd: DIR, env: ENV, idleMs });
      assert.deepEqual(end, { kind: 'idle', silentMs: idleMs });
      assert.equal(await gone(Number(/pid (\d+)/.exec(output)?.[1]), 5_000), true);
    });
  }
});

describe('termFirst (#1532)', () => {
  const held = (pid: number | undefined): HeldProcess => ({ pid, kill: () => true });
  const osError = (code: string): Error => Object.assign(new Error(`kill ${code}`), { code });

  /** A group signal that answers each look with the next of `looks` (undefined: still there), recording what it got. */
  function groupOf(looks: ReadonlyArray<string | undefined>, onTerm?: string): { send: GroupSignal; sent: Array<[number, NodeJS.Signals | 0]> } {
    const sent: Array<[number, NodeJS.Signals | 0]> = [];
    let look = 0;
    const send: GroupSignal = (pid, signal) => {
      sent.push([pid, signal]);
      const code = signal === 0 ? looks[Math.min(look++, looks.length - 1)] : onTerm;
      if (code !== undefined) {
        throw osError(code);
      }
    };
    return { send, sent };
  }

  /** A tree kill that only counts its calls. */
  function countingKill(): { kill: TreeKill; calls: Array<number | undefined> } {
    const calls: Array<number | undefined> = [];
    return { kill: async (target) => void calls.push(target.pid), calls };
  }

  it('sends the group SIGTERM and stops there once the group is gone, with no kill', async () => {
    const group = groupOf(['ESRCH']);
    const tree = countingKill();
    await termFirst(tree.kill, 5_000, group.send)(held(42), 0);
    assert.deepEqual(group.sent, [[42, 'SIGTERM'], [42, 0]]);
    assert.deepEqual(tree.calls, []);
  });

  it('kills the group once the grace is over while it is still there', async () => {
    const group = groupOf([undefined]);
    const tree = countingKill();
    await termFirst(tree.kill, 120, group.send)(held(42), 0);
    assert.equal(group.sent[0]?.[1], 'SIGTERM');
    assert.ok(group.sent.length > 1, 'looked at the group during the grace');
    assert.deepEqual(tree.calls, [42]);
  });

  it('takes a group it may not signal (EPERM) as still there, as macOS says of one ended and not yet reaped', async () => {
    const group = groupOf(['EPERM']);
    const tree = countingKill();
    await termFirst(tree.kill, 120, group.send)(held(42), 0);
    assert.deepEqual(tree.calls, [42]);
  });

  it('does nothing more when SIGTERM finds no group, or the process never started', async () => {
    const missing = groupOf([], 'ESRCH');
    const tree = countingKill();
    await termFirst(tree.kill, 5_000, missing.send)(held(42), 0);
    assert.deepEqual(missing.sent, [[42, 'SIGTERM']]);
    const unstarted = groupOf([]);
    await termFirst(tree.kill, 5_000, unstarted.send)(held(undefined), 0);
    assert.deepEqual(unstarted.sent, []);
    assert.deepEqual(tree.calls, []);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { hostNameIfKnown, hostOf, usageIfMetered } from '../cli/host.ts';
import { EXIT } from '../cli/runtime.ts';
import type { JsonRecord } from '../core/guards.ts';
import { APP, CliHarness, KIT, TEAM } from '../testing/cli-harness.ts';
import { HARNESS_POOL } from '../testing/login-pool.ts';
import type { EntryDeps } from './entry.ts';
import { runStatusLineEntry, streamEntryIo, type EntryIo } from './entry-run.ts';

const SESSION = '0000000a-0000-4000-8000-000000000002';
const LIMITED: JsonRecord = { ...TEAM, budget: { weeklyLimitW: 1_000_000_000 } };
const INPUT = JSON.stringify({ session_id: SESSION, cwd: APP, workspace: { current_dir: APP }, model: { display_name: 'Opus 5.5' } });

/** What one entry run did: what it wrote, and each full command it ran with that run's stdin. */
interface Recorded {
  readonly stdout: string[];
  readonly stderr: string[];
  readonly full: { readonly argv: readonly string[]; readonly input: string }[];
  depsAsked: number;
}

/** An entry io reading `input`, whose deps come from `deps` and whose full command only records that it ran. */
function recording(input: string, deps: () => Promise<EntryDeps>): { readonly io: EntryIo; readonly seen: Recorded } {
  const seen: Recorded = { stdout: [], stderr: [], full: [], depsAsked: 0 };
  const io: EntryIo = {
    readStdin: () => Promise.resolve(input),
    deps: () => {
      seen.depsAsked += 1;
      return deps();
    },
    write: (text) => seen.stdout.push(text),
    writeError: (text) => seen.stderr.push(text),
    runFull: (argv, given) => {
      seen.full.push({ argv, input: given });
      return Promise.resolve();
    },
  };
  return { io, seen };
}

/** The entry's deps on `kit`, as the command's runtime there has them. */
function depsOf(kit: CliHarness): EntryDeps {
  const runtime = kit.runtime();
  return {
    files: kit.files,
    now: () => kit.clock.now(),
    kitHome: KIT,
    cwd: APP,
    checkout: runtime.checkout,
    transcripts: runtime.transcripts,
    host: { name: hostNameIfKnown(runtime), pool: HARNESS_POOL, statusLine: hostOf(runtime).statusLine, usage: usageIfMetered(runtime), transcripts: undefined },
  };
}

/** A kit whose full status line already ran once for the session, so it kept the context the lean entry reads. */
async function primed(): Promise<CliHarness> {
  const kit = new CliHarness(LIMITED);
  assert.equal((await kit.run(['statusline'], { stdin: INPUT })).code, EXIT.ok);
  return kit;
}

const NO_DEPS = (): Promise<EntryDeps> => Promise.reject(new Error('no deps are built here'));

describe('runStatusLineEntry', () => {
  it('prints the line from the kept context, each warning on stderr, and runs no full command (T6808)', async () => {
    const [command, entry] = [await primed(), await primed()];
    const ran = await command.run(['statusline'], { stdin: INPUT });
    const { io, seen } = recording(INPUT, () => Promise.resolve(depsOf(entry)));
    await runStatusLineEntry([], io);
    assert.deepEqual(seen.stdout, ran.stdout.map((line) => `${line}\n`));
    assert.deepEqual(seen.stderr, ran.stderr.map((line) => `${line}\n`));
    assert.deepEqual(seen.full, []);
  });

  it('prints the input again for --pass', async () => {
    const { io, seen } = recording(`${INPUT}\n`, async () => depsOf(await primed()));
    await runStatusLineEntry(['--pass'], io);
    assert.deepEqual(seen.stdout, [`${INPUT}\n`]);
    assert.deepEqual(seen.full, []);
  });

  it('runs the full command with the same stdin when no context is kept yet', async () => {
    const { io, seen } = recording(INPUT, () => Promise.resolve(depsOf(new CliHarness(LIMITED))));
    await runStatusLineEntry(['--pass'], io);
    assert.deepEqual(seen.full, [{ argv: ['statusline', '--pass'], input: INPUT }]);
    assert.deepEqual(seen.stdout, []);
  });

  it('runs the full command when its deps cannot be built, as when the host does not load', async () => {
    const { io, seen } = recording(INPUT, NO_DEPS);
    await runStatusLineEntry([], io);
    assert.deepEqual(seen.full, [{ argv: ['statusline'], input: INPUT }]);
    assert.deepEqual([seen.stdout, seen.stderr], [[], []]);
  });

  it('leaves any other argument to the full command, so its usage error stays its own, building no deps', async () => {
    for (const argv of [['--pass', 'extra'], ['extra'], ['--other']]) {
      const { io, seen } = recording(INPUT, NO_DEPS);
      await runStatusLineEntry(argv, io);
      assert.deepEqual(seen.full, [{ argv: ['statusline', ...argv], input: INPUT }], argv.join(' '));
      assert.equal(seen.depsAsked, 0, argv.join(' '));
    }
  });

  it('never rejects: a full command that fails is one line on stderr, so the launcher does not run it again', async () => {
    const { io, seen } = recording(INPUT, NO_DEPS);
    await runStatusLineEntry(['--other'], { ...io, runFull: () => Promise.reject(new Error('the CLI did not load')) });
    assert.deepEqual(seen.stderr, ['teamrig statusline: the CLI did not load\n']);
  });
});

describe('streamEntryIo', () => {
  it('reads the whole stdin as text and writes each output to its own stream as given', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = streamEntryIo(Readable.from(['{"a":', '1}\n']), { write: (line) => out.push(line) }, { write: (line) => err.push(line) });
    assert.equal(await io.readStdin(), '{"a":1}\n');
    io.write('line\n');
    io.writeError('warning\n');
    assert.deepEqual([out, err], [['line\n'], ['warning\n']]);
  });
});

import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadShippedHosts } from '../../src/composition/host-ports.ts';
import { BLOCK_REASON_MARK, LIST_PATH, textHash } from '../../src/kit/launcher.ts';
import { hostDeps } from '../../src/testing/adapter-deps.ts';
import { isRecord } from '../lib/guards.ts';
import { fillLauncher, hostBlockReplies } from './block-replies.ts';

/**
 * The kit launcher with its table filled as the build fills it, run by Node and through a shell as a host's hook line
 * runs it: a block must reach the host whatever the shell does to the exit code. Node strips the types of a `.mts`
 * copy, so the spec needs no build.
 */

const VERSION = '1.2.3';
const replies = hostBlockReplies(await loadShippedHosts(hostDeps().run));
const answered = Object.entries(replies).flatMap(([host, events]) => Object.keys(events).map((event) => ({ host, event })));

/** Each answered host and event's own refusal, as a guard that refuses by itself writes it. */
const REFUSALS = Object.fromEntries(
  Object.entries(replies).map(([host, events]) => [
    host,
    Object.fromEntries(Object.entries(events).map(([event, reply]) => [event, reply.replaceAll(BLOCK_REASON_MARK, 'the guard said no')])),
  ]),
);

/** The entry script the kit home holds: it ends as the hook's name says; the refusals take the event as their last word. */
const ENTRY = `import { writeSync } from 'node:fs';
const words = process.argv.slice(2);
const fail = () => setTimeout(() => { throw new Error('late'); }, 10);
const refusal = () => (${JSON.stringify(REFUSALS)})[words[words.indexOf('--host') + 1]][words.at(-1)];
if (words.includes('block-then-throw')) { writeSync(1, refusal() + '\\n'); fail(); }
if (words.includes('half-then-throw')) { writeSync(1, refusal().slice(0, -1)); fail(); }
if (words.includes('crash')) process.exit(1);
if (words.includes('refuse')) process.exit(2);
if (words.includes('print-then-refuse')) { process.stdout.write('printed'); process.exitCode = 2; }
if (words.includes('answer-then-throw')) { writeSync(1, '{"answer":true}\\n'); fail(); }
`;

interface Ran {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

let kit = '';

/** Installs ENTRY as the current version; `changed` edits it after its hash was listed. */
async function install(changed: boolean = false): Promise<void> {
  const folder = join(kit, 'versions', VERSION);
  await rm(join(kit, 'versions'), { recursive: true, force: true });
  await mkdir(join(folder, 'dist', 'cli'), { recursive: true });
  await writeFile(join(folder, 'dist', 'cli', 'main.js'), changed ? `${ENTRY}// changed\n` : ENTRY);
  const list = `${JSON.stringify({ files: { 'dist/cli/main.js': textHash(ENTRY) } })}\n`;
  await writeFile(join(folder, LIST_PATH), list);
  await writeFile(join(kit, 'current'), `${VERSION}\n`);
  await writeFile(join(kit, 'current.json'), JSON.stringify({ format: 1, version: VERSION, listHash: textHash(list) }));
}

function start(program: string, args: readonly string[], options: Partial<SpawnSyncOptionsWithStringEncoding> = {}): Ran {
  const done = spawnSync(program, [...args], { encoding: 'utf8', timeout: 60_000, windowsHide: true, ...options });
  return { code: done.status, out: done.stdout, err: done.stderr };
}

const launcher = (): string => join(kit, 'bin', 'teamrig.mts');
const hookWords = (host: string, event: string, hook: string): readonly string[] => ['--launcher-event', event, 'hook', hook, '--host', host];
const run = (host: string, event: string, hook: string): Ran => start(process.execPath, [launcher(), ...hookWords(host, event, hook)]);

/** A run whose entry is told the event too, to answer in that event's words. */
const runRefusing = (host: string, event: string, hook: string): Ran => start(process.execPath, [launcher(), ...hookWords(host, event, hook), event]);

/** Each shell of this platform a host may start a hook line with, and how it takes the line. */
const SHELLS: Readonly<Record<string, (line: string) => Ran>> =
  process.platform === 'win32'
    ? {
        'powershell -Command': (line) => start('powershell.exe', ['-NoProfile', '-Command', line], { env: nodeFirst() }),
        'cmd /C': (line) => start('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { env: nodeFirst(), windowsVerbatimArguments: true }),
      }
    : { 'sh -c': (line) => start('sh', ['-c', line], { env: nodeFirst() }) };

/** This run's environment with the Node running it first on PATH, as the line names its program `node`. */
function nodeFirst(): NodeJS.ProcessEnv {
  const name = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...process.env, [name]: `${dirname(process.execPath)}${delimiter}${process.env[name] ?? ''}` };
}

/** Holds when `ran` ended 0 with one JSON object on standard output that says `reason`. */
function assertBlockedByReply(ran: Ran, reason: RegExp, what: string): void {
  assert.equal(ran.code, 0, `${what}: ${ran.err}`);
  assert.ok(isRecord(JSON.parse(ran.out)), `${what}: ${ran.out}`);
  assert.match(ran.out, reason, what);
}

describe('a block of the filled kit launcher', () => {
  before(async () => {
    kit = await mkdtemp(join(tmpdir(), 'teamrig-block-replies-'));
    await mkdir(join(kit, 'bin'));
    const source = await readFile(new URL('../../src/kit/launcher.ts', import.meta.url), 'utf8');
    await writeFile(launcher(), fillLauncher(source, replies));
    await writeFile(join(kit, 'package.json'), '{"type":"module"}\n');
  });
  after(async () => {
    await rm(kit, { recursive: true, force: true });
  });

  it('is the host’s own reply on exit 0 for a changed install, on each event a host declares', async () => {
    assert.ok(answered.length > 0);
    await install(true);
    for (const { host, event } of answered) {
      assertBlockedByReply(run(host, event, 'pass'), /teamrig files changed: dist\/cli\/main\.js/u, `${host} ${event}`);
    }
  });

  it('is the host’s own reply for a hook that crashes and for one that ends 2', async () => {
    await install();
    for (const { host, event } of answered) {
      assertBlockedByReply(run(host, event, 'crash'), /teamrig ended with exit 1/u, `${host} ${event}`);
      assertBlockedByReply(run(host, event, 'refuse'), /a hook refused this/u, `${host} ${event}`);
    }
  });

  it('stays exit 2 for a host that declares no reply, and for a hook that already printed', async () => {
    await install();
    const other = run('a-host-with-no-reply', 'PreToolUse', 'refuse');
    assert.deepEqual([other.code, other.out], [2, '']);
    for (const { host, event } of answered) {
      const printed = run(host, event, 'print-then-refuse');
      assert.deepEqual([printed.code, printed.out], [2, 'printed'], `${host} ${event}`);
    }
  });

  it('adds no second reply to an answer written with writeSync when the hook then crashes', async () => {
    await install();
    for (const { host, event } of answered) {
      const ran = run(host, event, 'answer-then-throw');
      assert.deepEqual([ran.code, ran.out], [2, '{"answer":true}\n'], `${host} ${event}: ${ran.err}`);
    }
  });

  it('keeps a guard’s own whole refusal when its process then crashes, and blocks by exit 2 on half of one', async () => {
    await install();
    for (const { host, event } of answered) {
      assertBlockedByReply(runRefusing(host, event, 'block-then-throw'), /the guard said no/u, `${host} ${event}`);
      const half = runRefusing(host, event, 'half-then-throw');
      assert.equal(half.code, 2, `${host} ${event}: ${half.err}`);
      assert.throws(() => JSON.parse(half.out), `${host} ${event}: ${half.out}`);
    }
  });

  it('lets a hook that passes go on, with nothing printed', async () => {
    await install();
    for (const { host, event } of answered) {
      const passed = run(host, event, 'pass');
      assert.deepEqual([passed.code, passed.out], [0, ''], `${host} ${event}: ${passed.err}`);
    }
  });

  for (const [name, shell] of Object.entries(SHELLS)) {
    it(`reaches the host through ${name}`, async () => {
      const guarded = answered.filter(({ event }) => event === 'PreToolUse');
      assert.ok(guarded.length > 0);
      const line = (host: string, hook: string): string => `node "${launcher()}" ${hookWords(host, 'PreToolUse', hook).join(' ')}`;
      await install();
      for (const { host } of guarded) {
        assertBlockedByReply(shell(line(host, 'refuse')), /a hook refused this/u, host);
        assertBlockedByReply(shell(`${line(host, 'block-then-throw')} PreToolUse`), /the guard said no/u, host);
        assert.notEqual(shell(`${line(host, 'half-then-throw')} PreToolUse`).code, 0, host);
      }
      await install(true);
      for (const { host } of guarded) assertBlockedByReply(shell(line(host, 'pass')), /teamrig files changed/u, host);
    });
  }
});

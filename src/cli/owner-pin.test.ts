import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { HostServes, HostVersion } from '../composition/terminal-host-repin.ts';
import { formatConfig } from '../config/load.ts';
import type { PinnedHost } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { APP, CLAUDE_SESSION, CliHarness, CONFIG_PATH, TEAM, TEAM_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { FakeTerminalHosts } from '../testing/fake-terminal-hosts.ts';
import { ok } from '../testing/hired-team.ts';
import { EXIT } from './runtime.ts';

const MANIFEST = '/opt/term/teamrig-host.json';
const OLD_SHA = 'a'.repeat(64);
const NEW_SHA = 'b'.repeat(64);
const OLDEST_SHA = 'c'.repeat(64);
const OTHER_SHA = 'd'.repeat(64);
const DIR = join(TEAM_HOME, 'terminal-hosts');
const OLD_PIN = { manifest: MANIFEST, sha256: OLD_SHA, args: ['--serve'] };
const NEW_PIN = { ...OLD_PIN, sha256: NEW_SHA };
const OLDEST_PIN = { manifest: MANIFEST, sha256: OLDEST_SHA };
const OTHER_PIN = { path: '/opt/other/host', sha256: OTHER_SHA };
const OLD: HostVersion = { pin: OLD_PIN, version: '1.4.0', files: new Map([['host.mjs', '1'], ['wire.mjs', '2'], ['gone.mjs', '3']]) };
const NEW: HostVersion = { pin: NEW_PIN, version: '1.5.0', files: new Map([['host.mjs', '4'], ['wire.mjs', '2'], ['meta.mjs', '5']]) };
const SERVES: HostServes = { kind: 'serves', interfaces: ['1.0', '1.2'], requests: ['open', 'focus'], compatible: true };
/** What Claude Code sets for an agent's tool call, a script that call runs and a hook command. */
const UNDER_CLAUDE_CODE = { CLAUDECODE: '1' };

const COMPARED = [
  'term',
  '  pinned  1.4.0  manifest aaaa…aaaa',
  '  new     1.5.0  manifest bbbb…bbbb',
  '  files   1 changed, 1 added, 1 removed (gone.mjs, host.mjs, meta.mjs)',
  '  ran the new version once, for its capabilities',
  '  speaks  interface 1.0, 1.2; teamrig needs 1.x: compatible',
  '  serves  open focus',
];

interface World {
  readonly kit: CliHarness;
  readonly hosts: FakeTerminalHosts;
  run(args: readonly string[], options?: RunOptions): Promise<CliResult>;
}

/** A team that pins `term` as `pin` beside another host, whose files are the new version now. */
function world(pin: unknown = OLD_PIN): World {
  const kit = new CliHarness({ ...TEAM, terminalHosts: { term: pin, other: OTHER_PIN } });
  const hosts = new FakeTerminalHosts();
  hosts.now = { kind: 'found', version: NEW };
  hosts.answer = SERVES;
  hosts.kept.set(OLD_SHA, OLD);
  hosts.kept.set(NEW_SHA, NEW);
  return { kit, hosts, run: (args, options = {}) => kit.run(['owner', 'pin', ...args], { ...options, terminalHosts: hosts }) };
}

function configOf(kit: CliHarness): JsonRecord {
  const config: unknown = JSON.parse(kit.files.get(CONFIG_PATH) ?? 'null');
  assert.ok(isRecord(config));
  return config;
}

function hostsOf(kit: CliHarness): JsonRecord {
  const hosts = configOf(kit)['terminalHosts'];
  assert.ok(isRecord(hosts));
  return hosts;
}

/** Asserts the run was refused as `reason` says, with the config as it was and no copy removed. */
async function assertRefused({ kit, hosts, run }: World, args: readonly string[], reason: RegExp, options: RunOptions = {}): Promise<CliResult> {
  const before = kit.files.get(CONFIG_PATH);
  const result = await run(args, options);
  assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
  assert.match(result.stdout.at(-1) ?? '', reason);
  assert.equal(kit.files.get(CONFIG_PATH), before);
  assert.deepEqual(hosts.pruned, []);
  return result;
}

describe('teamrig owner pin', () => {
  it("pins the host's files as they are now, after showing both versions and what the new one serves, and keeps the pin before", async () => {
    const { kit, run } = world();
    const before = kit.files.get(CONFIG_PATH);
    const result = ok(await run(['term']));
    const backup = join(TEAM_HOME, 'backups', 'config.owner-pin.json');
    assert.deepEqual(result.stdout, [...COMPARED, `PINNED term 1.5.0; the old config is at ${backup}`]);
    assert.deepEqual(hostsOf(kit), { term: { ...NEW_PIN, previous: OLD_PIN }, other: OTHER_PIN });
    assert.equal(kit.files.get(backup), before);
    ok(await kit.run(['config', 'validate']));
  });

  it('runs the version it would pin, once, in the folder of copies of the team', async () => {
    const { hosts, run } = world();
    ok(await run(['term']));
    assert.deepEqual(hosts.ran, [{ dir: DIR, pin: { ...NEW_PIN, previous: OLD_PIN } }]);
  });

  it('removes the copies no pin names, keeping the current and the one before of every host', async () => {
    const { hosts, run } = world({ ...OLD_PIN, previous: OLDEST_PIN });
    ok(await run(['term']));
    assert.deepEqual(hosts.pruned, [{ dir: DIR, keep: [OLD_SHA, NEW_SHA, OTHER_SHA] }]);
  });

  it('keeps the new pin, with a warning, when the copies cannot be removed', async () => {
    const { kit, hosts, run } = world();
    hosts.pruneError = new Error('EBUSY');
    const result = ok(await run(['term']));
    assert.deepEqual(result.stderr, [`WARN the copies no pin names were not all removed from ${DIR}: EBUSY`]);
    assert.deepEqual(hostsOf(kit)['term'], { ...NEW_PIN, previous: OLD_PIN });
  });

  it('names a version whose copy is not kept by its hash alone', async () => {
    const { hosts, run } = world();
    hosts.kept.clear();
    const result = ok(await run(['term', '--preview']));
    assert.deepEqual(result.stdout.slice(1, 4), [
      '  pinned  version unknown  manifest aaaa…aaaa',
      '  new     1.5.0  manifest bbbb…bbbb',
      '  files   3 listed; no copy of the pinned version is kept to compare',
    ]);
  });

  it('shows two versions of the same files as none changed', async () => {
    const { hosts, run } = world();
    hosts.now = { kind: 'found', version: { ...NEW, files: OLD.files ?? new Map() } };
    const result = ok(await run(['term', '--preview']));
    assert.equal(result.stdout[3], '  files   0 changed, 0 added, 0 removed');
  });

  it('pins a host of one file by its hash, with no argument list where it has none', async () => {
    const { kit, hosts, run } = world();
    const now: PinnedHost = { path: OTHER_PIN.path, sha256: NEW_SHA, args: [] };
    hosts.now = { kind: 'found', version: { pin: now } };
    hosts.answer = { kind: 'serves', interfaces: ['1.0'], requests: [], compatible: true };
    hosts.kept.clear();
    const result = ok(await run(['other']));
    assert.deepEqual(result.stdout.slice(0, -1), [
      'other',
      '  pinned  sha256 dddd…dddd',
      '  new     sha256 bbbb…bbbb',
      '  ran the new version once, for its capabilities',
      '  speaks  interface 1.0; teamrig needs 1.x: compatible',
      '  serves  nothing',
    ]);
    assert.match(result.stdout.at(-1) ?? '', /^PINNED other sha256 bbbb…bbbb; the old config is at /);
    assert.deepEqual(hostsOf(kit), { term: OLD_PIN, other: { path: OTHER_PIN.path, sha256: NEW_SHA, previous: OTHER_PIN } });
  });

  it('refuses a host that does not answer or speaks no interface of our major, showing why', async () => {
    const silent = world();
    silent.hosts.answer = { kind: 'failed', why: 'it exited with code 1' };
    const failed = await assertRefused(silent, ['term'], /^REFUSED term is not pinned: the new version did not answer for its capabilities$/);
    assert.equal(failed.stdout.at(-2), '  failed  it exited with code 1');
    const other = world();
    other.hosts.answer = { kind: 'serves', interfaces: ['2.0'], requests: ['open'], compatible: false };
    const incompatible = await assertRefused(other, ['term'], /^REFUSED term is not pinned: it speaks no interface of 1\.x$/);
    assert.equal(incompatible.stdout.at(-3), '  speaks  interface 2.0; teamrig needs 1.x: incompatible');
    const none = world();
    none.hosts.answer = { kind: 'serves', interfaces: [], requests: ['open'], compatible: false };
    const mute = await assertRefused(none, ['term', '--preview'], /^REFUSED term is not pinned: it speaks no interface of 1\.x$/);
    assert.equal(mute.stdout.at(-3), '  speaks  no interface; teamrig needs 1.x: incompatible');
  });

  it('refuses files that cannot be pinned and files already pinned, running nothing', async () => {
    const broken = world();
    broken.hosts.now = { kind: 'refused', why: 'its manifest is refused: it is no JSON' };
    await assertRefused(broken, ['term'], /^REFUSED term cannot be pinned: its manifest is refused: it is no JSON$/);
    const same = world();
    same.hosts.now = { kind: 'found', version: OLD };
    await assertRefused(same, ['term'], /^REFUSED term is pinned to its files as they are now \(1\.4\.0 {2}manifest aaaa…aaaa\); nothing to pin$/);
    assert.deepEqual([...broken.hosts.ran, ...same.hosts.ran], []);
  });

  it('refuses when the entry changed while the host ran', async () => {
    const { kit, hosts, run } = world();
    const changed = { ...TEAM, terminalHosts: { term: { ...OLD_PIN, args: ['--other'] }, other: OTHER_PIN } };
    hosts.whileServing = () => kit.files.write(CONFIG_PATH, formatConfig(changed));
    const result = await run(['term']);
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.at(-1) ?? '', /^REFUSED terminalHosts\.term changed while this ran; run it again$/);
    assert.deepEqual(configOf(kit), changed);
    assert.deepEqual(hosts.pruned, []);
  });

  it('takes a change of any other key made while the host ran', async () => {
    const { kit, hosts, run } = world();
    const meanwhile = { path: '/opt/third/host', sha256: OLDEST_SHA };
    hosts.whileServing = () => kit.files.write(CONFIG_PATH, formatConfig({ ...TEAM, terminalHosts: { term: OLD_PIN, third: meanwhile } }));
    ok(await run(['term']));
    assert.deepEqual(hostsOf(kit), { term: { ...NEW_PIN, previous: OLD_PIN }, third: meanwhile });
    assert.deepEqual(hosts.pruned, [{ dir: DIR, keep: [OLD_SHA, NEW_SHA, OLDEST_SHA] }]);
  });

  it('names the hosts a team pins when it is given another, and takes one host only', async () => {
    const { kit, run } = world();
    const wrong = await run(['nope']);
    assert.equal(wrong.code, EXIT.usage);
    assert.match([...wrong.stdout, ...wrong.stderr].join('\n'), /"nope" is no host in terminalHosts; one of: term, other/);
    const before = kit.files.get(CONFIG_PATH);
    for (const args of [[], ['term', 'other'], ['__proto__'], ['toString']]) {
      assert.equal((await run(args)).code, EXIT.usage, args.join(' '));
    }
    assert.equal(kit.files.get(CONFIG_PATH), before);
    const none = await new CliHarness().run(['owner', 'pin', 'term']);
    assert.match([...none.stdout, ...none.stderr].join('\n'), /"term" is no host in terminalHosts; the team pins none/);
  });
});

describe('teamrig owner pin --preview', () => {
  it('shows what a pin would do, having run the new version once, and pins nothing', async () => {
    const { kit, hosts, run } = world();
    const before = kit.files.get(CONFIG_PATH);
    const result = ok(await run(['term', '--preview']));
    assert.deepEqual(result.stdout, [...COMPARED, 'PREVIEW nothing pinned; run `teamrig owner pin term` to pin 1.5.0.']);
    assert.equal(kit.files.get(CONFIG_PATH), before);
    assert.deepEqual([hosts.ran.length, hosts.pruned], [1, []]);
  });
});

describe('teamrig owner pin --rollback', () => {
  const PINNED = { ...NEW_PIN, previous: OLD_PIN };

  it("puts the pin before back, run from the team's copy, after showing the same the other way round", async () => {
    const { kit, hosts, run } = world(PINNED);
    const result = ok(await run(['term', '--rollback']));
    assert.deepEqual(result.stdout.slice(0, 5), [
      'term',
      '  pinned  1.5.0  manifest bbbb…bbbb',
      '  back    1.4.0  manifest aaaa…aaaa',
      '  files   1 changed, 1 added, 1 removed (gone.mjs, host.mjs, meta.mjs)',
      '  ran the kept copy once, for its capabilities',
    ]);
    assert.match(result.stdout.at(-1) ?? '', /^PINNED term 1\.4\.0, the pin before; the old config is at /);
    assert.deepEqual(hosts.ran, [{ dir: DIR, pin: { ...OLD_PIN, staged: true, previous: NEW_PIN } }]);
    assert.deepEqual(hostsOf(kit)['term'], { ...OLD_PIN, staged: true, previous: NEW_PIN });
    ok(await kit.run(['config', 'validate']));
  });

  it('goes back again to the pin it left, still from the copy', async () => {
    const { kit, run } = world(PINNED);
    ok(await run(['term', '--rollback']));
    ok(await run(['term', '--rollback']));
    assert.deepEqual(hostsOf(kit)['term'], { ...NEW_PIN, staged: true, previous: OLD_PIN });
  });

  it('is left by a pin of the files as they are now, and the pin before it stays', async () => {
    const { kit, run } = world({ ...OLD_PIN, staged: true, previous: NEW_PIN });
    ok(await run(['term']));
    assert.deepEqual(hostsOf(kit)['term'], { ...NEW_PIN, previous: OLD_PIN });
    const same = world({ ...NEW_PIN, staged: true, previous: OLD_PIN });
    ok(await same.run(['term']));
    assert.deepEqual(hostsOf(same.kit)['term'], { ...NEW_PIN, previous: OLD_PIN });
    const first = world({ ...NEW_PIN, staged: true });
    ok(await first.run(['term']));
    assert.deepEqual(hostsOf(first.kit)['term'], NEW_PIN);
  });

  it('previews without changing the pin', async () => {
    const { kit, run } = world(PINNED);
    const before = kit.files.get(CONFIG_PATH);
    const result = ok(await run(['term', '--rollback', '--preview']));
    assert.equal(result.stdout.at(-1), 'PREVIEW nothing pinned; run `teamrig owner pin term --rollback` to go back to 1.4.0.');
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses a host with no pin before, and a copy that does not answer', async () => {
    const first = world();
    await assertRefused(first, ['term', '--rollback'], /^REFUSED term has no pin before this one to go back to$/);
    assert.deepEqual(first.hosts.ran, []);
    const gone = world(PINNED);
    gone.hosts.answer = { kind: 'failed', why: 'its manifest is not there' };
    await assertRefused(gone, ['term', '--rollback'], /^REFUSED term is not pinned: the kept copy did not answer for its capabilities$/);
  });
});

describe("teamrig owner pin is the owner's alone", () => {
  it('refuses every form where an agent runs it, the preview too, running nothing', async () => {
    for (const args of [['term'], ['term', '--preview'], ['term', '--rollback'], ['term', '--rollback', '--preview']]) {
      const pinned = world({ ...NEW_PIN, previous: OLD_PIN });
      await assertRefused(
        pinned,
        args,
        /^REFUSED teamrig owner pin acts as the owner, so it is refused where an agent runs it \(CLAUDECODE is set: an agent's tool call, a script it runs or a hook\); the owner runs it in their own terminal or types \/teamrig owner pin in a tab$/,
        { env: UNDER_CLAUDE_CODE },
      );
      assert.deepEqual(pinned.hosts.ran, [], args.join(' '));
    }
  });

  it('runs when the owner types it as /teamrig in a tab', async () => {
    const { kit, hosts } = world();
    const stdin = JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, args: 'owner pin term', origin: 'composer' });
    ok(await kit.run(['hook', 'slash-command'], { stdin, terminalHosts: hosts }));
    assert.deepEqual(hostsOf(kit)['term'], { ...NEW_PIN, previous: OLD_PIN });
  });
});

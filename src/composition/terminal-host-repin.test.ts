import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { sha256Of } from '../adapters/terminals/protocol/spawn.ts';
import type { PinnedHost, TerminalHostPin } from '../config/types.ts';
import { nodeFileBytes } from '../core/file-bytes.ts';
import type { Env } from '../core/home.ts';
import { realSleep } from '../core/lock.ts';
import { hostPinChanges } from './terminal-host-pins.ts';
import { nodeHostRunPorts, terminalHostOps, type FoundVersion, type TerminalHostOps } from './terminal-host-repin.ts';
import type { HostRunPorts } from './terminal-host-run.ts';

const fileBytes = nodeFileBytes(realSleep);
const readFile = async (path: string): Promise<Uint8Array | undefined> => await fileBytes.read(path);

const roots: string[] = [];
const POSIX = process.platform !== 'win32';

after(async () => {
  await Promise.all(roots.map((dir) => rm(dir, { recursive: true, force: true })));
});

function shaOf(text: string): string {
  return sha256Of(new TextEncoder().encode(text));
}

/**
 * A bundle's native entry: the first bytes of a program this system loads, which is all teamrig's check of it reads.
 * The specs' runs stand node in for it, on the copy's own `host.mjs` (`opsOf`), so each runs the checked copy with no
 * program built for each system.
 */
const ENTRY = POSIX ? 'example-host' : 'example-host.exe';
const ENTRY_BYTES = new Uint8Array(POSIX ? [0x7f, 0x45, 0x4c, 0x46] : [0x4d, 0x5a]);
const ENTRY_SHA = sha256Of(ENTRY_BYTES);

/** The real operations, with node run on `host.mjs` beside a staged entry in the entry's place. */
function opsOf(env: Env): TerminalHostOps {
  const ports = nodeHostRunPorts(env, process.pid, fileBytes);
  return terminalHostOps({
    ...ports,
    run: async (request) => {
      const { program: entry, args } = request;
      return await ports.run(basename(entry) === ENTRY ? { ...request, program: process.execPath, args: [join(dirname(entry), 'host.mjs'), ...args] } : request);
    },
  });
}

/** The code of a host that answers `result`, an expression, to whatever request it is sent. */
function program(result: string): string {
  return `let input = '';
for await (const chunk of process.stdin) input += chunk;
const { id } = JSON.parse(input);
process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: ${result} }) + '\\n');
`;
}

function capable(interfaces: readonly string[], requests: readonly string[]): string {
  return program(JSON.stringify({ interface: '1.0', requests, interfaces, seesDraft: true }));
}

interface Place {
  readonly root: string;
  readonly dir: string;
  readonly ops: TerminalHostOps;
}

async function place(): Promise<Place> {
  const base = await mkdtemp(join(tmpdir(), 'teamrig-repin-'));
  roots.push(base);
  const root = join(base, 'host');
  await mkdir(root);
  return { root, dir: join(base, 'copies'), ops: opsOf(process.env) };
}

/** Writes one version of a host of its entry and `files` at `root`, and gives the pin of it. */
async function install(root: string, version: string, files: Readonly<Record<string, string>>): Promise<PinnedHost> {
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  await writeFile(join(root, ENTRY), ENTRY_BYTES);
  for (const [path, text] of Object.entries(files)) {
    await writeFile(join(root, path), text);
  }
  const hashes = { [ENTRY]: ENTRY_SHA, ...Object.fromEntries(Object.entries(files).map(([path, text]) => [path, shaOf(text)])) };
  const text = JSON.stringify({ teamrigHost: 1, name: 'example', version, runtime: 'native', entry: ENTRY, files: hashes });
  const manifest = join(root, 'teamrig-host.json');
  await writeFile(manifest, text);
  return { manifest, sha256: shaOf(text), args: ['--serve'] };
}

function whyOf(found: FoundVersion): string {
  return found.kind === 'refused' ? found.why : 'found';
}

describe('terminalHostOps.found', () => {
  it("reads the version of the host's files as they are now, whatever the pin's hash, and keeps its arguments", async () => {
    const { root, ops } = await place();
    const old = await install(root, '1.4.0', { 'host.mjs': capable(['1.0'], []) });
    const text = capable(['1.0'], ['open']);
    const now = await install(root, '1.5.0', { 'host.mjs': text });
    assert.notEqual(now.sha256, old.sha256);
    assert.deepEqual(await ops.found(old), { kind: 'found', version: { pin: now, version: '1.5.0', files: new Map([[ENTRY, ENTRY_SHA], ['host.mjs', shaOf(text)]]) } });
  });

  it('reads a host of one file by its hash', async () => {
    const { root, ops } = await place();
    const path = join(root, 'host');
    await writeFile(path, 'program');
    const found = await ops.found({ path, sha256: 'a'.repeat(64), args: ['x'] });
    assert.deepEqual(found, { kind: 'found', version: { pin: { path, sha256: shaOf('program'), args: ['x'] } } });
  });

  it('reads a host of one file as the check judges its pin, through a link too, so re-pin, run and check read the same bytes', async () => {
    const { root, ops } = await place();
    const target = join(root, 'host-1.0');
    await writeFile(target, 'program');
    const paths = [target];
    // A file link needs a privilege Windows grants only in developer mode, so the link runs on POSIX alone.
    if (POSIX) {
      const link = join(root, 'host');
      await symlink(target, link);
      paths.push(link);
    }
    for (const path of paths) {
      const found = await ops.found({ path, sha256: 'a'.repeat(64), args: [] });
      assert.deepEqual(found, { kind: 'found', version: { pin: { path, sha256: shaOf('program'), args: [] } } }, path);
      assert.equal(await hostPinChanges(join(root, 'copies'), readFile)({ path, sha256: shaOf('program'), args: [] }), undefined, path);
    }
  });

  it('refuses files that are gone, not what the manifest lists, or no manifest at all', async () => {
    const { root, ops } = await place();
    const pin = await install(root, '1.4.0', { 'host.mjs': capable(['1.0'], []), 'wire.mjs': 'export {};\n' });
    const manifest = join(root, 'teamrig-host.json');
    await writeFile(join(root, 'wire.mjs'), 'changed');
    assert.equal(whyOf(await ops.found(pin)), 'its files do not match its manifest (wire.mjs)');
    await writeFile(manifest, '{');
    assert.match(whyOf(await ops.found(pin)), /^its manifest is refused: /);
    await rm(manifest);
    assert.equal(whyOf(await ops.found(pin)), `${manifest} is not there`);
    await mkdir(manifest);
    assert.match(whyOf(await ops.found(pin)), /teamrig-host\.json /);
  });

  it('refuses a manifest that changed between its two reads, and a read the system refused', async () => {
    const { root } = await place();
    let reads = 0;
    const ports: HostRunPorts = {
      read: async () => {
        reads += 1;
        return { kind: 'bytes', bytes: new TextEncoder().encode(`{"read":${reads}}`) };
      },
      readFile: () => Promise.reject(new Error('one file')),
      stageFile: () => () => Promise.reject(new Error('staged')),
      stageBundle: () => () => Promise.reject(new Error('staged')),
      run: () => Promise.reject(new Error('run')),
      env: {},
      platform: 'linux',
    };
    const pin: PinnedHost = { manifest: join(root, 'teamrig-host.json'), sha256: 'a'.repeat(64), args: [] };
    assert.equal(whyOf(await terminalHostOps(ports).found(pin)), 'its manifest changed while teamrig read it');
    const refusing = terminalHostOps({ ...ports, read: () => Promise.reject(new Error('EACCES')) });
    assert.equal(whyOf(await refusing.found(pin)), 'its files cannot be read: EACCES');
  });
});

describe('terminalHostOps.port', () => {
  it("is the pinned host's terminal, run from its checked copy at each request and at none before", async () => {
    const { root, dir, ops } = await place();
    const pin = await install(root, '1.4.0', { 'host.mjs': capable(['1.0'], ['open', 'focus']) });
    const port = await ops.port(dir, pin);
    await assert.rejects(readdir(dir), 'no copy is made before a request');
    const answer = await port.capabilities();
    assert.deepEqual('requests' in answer ? answer.requests : answer, ['open', 'focus']);
    assert.deepEqual((await readdir(dir)).sort(), [pin.sha256, `${pin.sha256}.json`]);
  });
});

describe('terminalHostOps.serves', () => {
  it('copies the pinned files to the folder of copies, runs the copy and tells what it serves', async () => {
    const { root, dir, ops } = await place();
    const pin = await install(root, '1.4.0', { 'host.mjs': capable(['1.0', '1.2'], ['open', 'focus']) });
    assert.deepEqual(await ops.serves(dir, pin), { kind: 'serves', interfaces: ['1.0', '1.2'], requests: ['open', 'focus'], compatible: true });
    assert.deepEqual((await readdir(dir)).sort(), [pin.sha256, `${pin.sha256}.json`]);
  });

  it('tells the variables the host says hold a secret, unchecked, and what of them it could not read', async () => {
    const { root, dir, ops } = await place();
    const answered = async (version: string, secretEnv: unknown): Promise<unknown> => {
      const pin = await install(root, version, { 'host.mjs': program(JSON.stringify({ interface: '1.0', requests: [], interfaces: ['1.0'], seesDraft: true, secretEnv })) });
      return await ops.serves(dir, pin);
    };
    const serves = { kind: 'serves', interfaces: ['1.0'], requests: [], compatible: true };
    assert.deepEqual(await answered('1.4.0', ['TERM_KEY', 'PATH']), { ...serves, secretEnv: ['TERM_KEY', 'PATH'] });
    assert.deepEqual(await answered('1.4.1', ['TERM_KEY', 1]), { ...serves, secretEnv: ['TERM_KEY'], secretEnvUnread: '1 item of secretEnv that is no text' });
    assert.deepEqual(await answered('1.4.2', 'TERM_KEY'), { ...serves, secretEnvUnread: 'secretEnv, which is no list' });
  });

  it('tells a host of another major as incompatible, and one that fails with why', async () => {
    const { root, dir, ops } = await place();
    const other = await install(root, '2.0.0', { 'host.mjs': capable(['2.0'], ['open']) });
    assert.deepEqual(await ops.serves(dir, other), { kind: 'serves', interfaces: ['2.0'], requests: ['open'], compatible: false });
    const failing = await install(root, '2.0.1', { 'host.mjs': 'process.exit(3);\n' });
    const answer = await ops.serves(dir, failing);
    assert.match(answer.kind === 'failed' ? answer.why : '', /exited with code 3/);
  });

  it('runs no file that no longer matches the pin', async () => {
    const { root, dir, ops } = await place();
    const pin = await install(root, '1.4.0', { 'host.mjs': capable(['1.0'], []) });
    await writeFile(join(root, 'host.mjs'), capable(['1.0'], ['open']));
    const answer = await ops.serves(dir, pin);
    assert.match(answer.kind === 'failed' ? answer.why : '', /no longer matches its manifest/);
  });

  it('runs a host on the short environment alone', async () => {
    const { root, dir } = await place();
    const ops = opsOf({ ...process.env, TEAMRIG_SECRET: 'x', NODE_OPTIONS: '--no-warnings' });
    const text = program("{ interface: '1.0', requests: [], interfaces: ['1.' + Number('TEAMRIG_SECRET' in process.env || 'NODE_OPTIONS' in process.env)], seesDraft: true }");
    const pin = await install(root, '1.4.0', { 'host.mjs': text });
    assert.deepEqual(await ops.serves(dir, pin), { kind: 'serves', interfaces: ['1.0'], requests: [], compatible: true });
  });

  it("runs a rolled-back pin from the team's copy, with nothing of the host's folder left", async () => {
    const { root, dir, ops } = await place();
    const old = await install(root, '1.4.0', { 'host.mjs': capable(['1.0'], ['open']) });
    await ops.serves(dir, old);
    await rm(root, { recursive: true });
    const staged: TerminalHostPin = { ...old, staged: true };
    assert.deepEqual(await ops.serves(dir, staged), { kind: 'serves', interfaces: ['1.0'], requests: ['open'], compatible: true });
    assert.equal(await hostPinChanges(dir, readFile)(staged), undefined);
  });

  it('refuses a rolled-back pin whose copy is changed or gone, and check names it', async () => {
    const { root, dir, ops } = await place();
    const old = await install(root, '1.4.0', { 'host.mjs': capable(['1.0'], ['open']) });
    await ops.serves(dir, old);
    const staged: TerminalHostPin = { ...old, staged: true };
    await writeFile(join(dir, old.sha256, 'host.mjs'), capable(['1.0'], ['open', 'close']));
    assert.equal((await ops.serves(dir, staged)).kind, 'failed');
    assert.match((await hostPinChanges(dir, readFile)(staged)) ?? '', /changed host\.mjs$/);
    await ops.prune(dir, new Set());
    assert.equal((await ops.serves(dir, staged)).kind, 'failed');
    assert.equal(await hostPinChanges(dir, readFile)(staged), 'its manifest is not there');
  });

  it('runs a host of one file, and after a rollback its copy', async () => {
    const { root, dir, ops } = await place();
    const path = join(root, 'host');
    // The host here is a shell script, which Windows cannot run as a program: there the spec checks only that bytes
    // other than the pin's never run, and the runs stay POSIX-only.
    if (!POSIX) {
      await writeFile(path, 'newer');
      assert.equal((await ops.serves(dir, { path, sha256: shaOf('older'), args: [] })).kind, 'failed');
      return;
    }
    const answer = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { interface: '1.0', requests: ['open'], interfaces: ['1.0'], seesDraft: false } });
    const text = `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${answer}'\n`;
    await writeFile(path, text);
    const pin: PinnedHost = { path, sha256: shaOf(text), args: [] };
    const serves = { kind: 'serves', interfaces: ['1.0'], requests: ['open'], compatible: true };
    assert.deepEqual(await ops.serves(dir, pin), serves);
    await writeFile(path, 'newer');
    assert.equal((await ops.serves(dir, pin)).kind, 'failed');
    const staged: TerminalHostPin = { ...pin, staged: true };
    assert.deepEqual(await ops.serves(dir, staged), serves);
    assert.equal(await hostPinChanges(dir, readFile)(staged), undefined);
  });

  it('answers failed for a host of one file that is gone or is no file', async () => {
    const { root, dir, ops } = await place();
    const path = join(root, 'host');
    const pin: PinnedHost = { path, sha256: 'a'.repeat(64), args: [] };
    assert.equal((await ops.serves(dir, pin)).kind, 'failed');
    await mkdir(path);
    const folder = await ops.serves(dir, pin);
    // A folder is read as the check reads a one-file pin, which names the read that failed.
    assert.match(folder.kind === 'failed' ? folder.why : '', /could not read or copy the terminal program /);
  });
});

describe('terminalHostOps.pinned', () => {
  it('names a pinned version by the manifest kept with its copy, and by its hash where none is', async () => {
    const { root, dir, ops } = await place();
    const text = capable(['1.0'], []);
    const pin = await install(root, '1.4.0', { 'host.mjs': text });
    assert.deepEqual(await ops.pinned(dir, pin), { pin });
    await ops.serves(dir, pin);
    assert.deepEqual(await ops.pinned(dir, pin), { pin, version: '1.4.0', files: new Map([[ENTRY, ENTRY_SHA], ['host.mjs', shaOf(text)]]) });
    const one: PinnedHost = { path: join(root, 'host'), sha256: pin.sha256, args: [] };
    assert.deepEqual(await ops.pinned(dir, one), { pin: one });
  });
});

describe('terminalHostOps.prune', () => {
  it('removes each copy and its manifest that no pin names, and nothing else in the folder', async () => {
    const { dir, ops } = await place();
    const [kept, old] = ['a'.repeat(64), 'b'.repeat(64)];
    for (const sha256 of [kept, old]) {
      await mkdir(join(dir, sha256), { recursive: true });
      await writeFile(join(dir, sha256, 'host.mjs'), '');
      await writeFile(join(dir, `${sha256}.json`), '{}');
    }
    await writeFile(join(dir, 'notes.txt'), '');
    await writeFile(join(dir, `${old}.json.bak`), '');
    await ops.prune(dir, new Set([kept]));
    assert.deepEqual((await readdir(dir)).sort(), [kept, `${kept}.json`, `${old}.json.bak`, 'notes.txt'].sort());
  });

  it('takes a folder not made yet as holding none, and throws what else the system refuses', async () => {
    const { root, dir, ops } = await place();
    await ops.prune(dir, new Set());
    const file = join(root, 'a-file');
    await writeFile(file, '');
    await assert.rejects(ops.prune(file, new Set()));
  });
});

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { importFromFolder, loadOverlayPackages, NODE_PTY, XTERM_HEADLESS, type ModuleImporter } from './packages.ts';

const FOLDER = 'overlay-packages';

class Terminal {
  write(): void {}
  resize(): void {}
  dispose(): void {}
  readonly buffer = {};
}

/** An importer that answers each package by name from `modules`, throwing for one it does not hold, keeping each call. */
function importerOf(modules: Readonly<Record<string, unknown>>): { readonly importer: ModuleImporter; readonly calls: [string, string][] } {
  const calls: [string, string][] = [];
  return {
    calls,
    importer: (name, folder) => {
      calls.push([name, folder]);
      if (!(name in modules)) return Promise.reject(new Error(`Cannot find module '${name}'`));
      return Promise.resolve(modules[name]);
    },
  };
}

const BOTH = { [NODE_PTY]: { default: { spawn: () => undefined } }, [XTERM_HEADLESS]: { default: { Terminal } } };

describe('loadOverlayPackages', () => {
  it('loads both packages from the folder and makes the pseudo-terminals and screen models over them', async () => {
    const { importer, calls } = importerOf(BOTH);
    const load = await loadOverlayPackages(FOLDER, importer);
    assert.equal(load.kind, 'loaded');
    assert.deepEqual(calls, [[NODE_PTY, FOLDER], [XTERM_HEADLESS, FOLDER]]);
    if (load.kind === 'loaded') {
      assert.equal(typeof load.packages.pty.start, 'function');
      assert.equal(typeof load.packages.screens.make({ cols: 1, rows: 1 }).redraw, 'function');
    }
  });

  it('answers why when a package fails to load, so the overlay falls back to the window, loading no further', async () => {
    const { importer, calls } = importerOf({ [XTERM_HEADLESS]: BOTH[XTERM_HEADLESS] });
    assert.deepEqual(await loadOverlayPackages(FOLDER, importer), { kind: 'missing', why: `node-pty did not load from ${FOLDER}: Cannot find module 'node-pty'` });
    assert.equal(calls.length, 1);
    const xtermMissing = importerOf({ [NODE_PTY]: BOTH[NODE_PTY] }).importer;
    assert.deepEqual(await loadOverlayPackages(FOLDER, xtermMissing), { kind: 'missing', why: `@xterm/headless did not load from ${FOLDER}: Cannot find module '@xterm/headless'` });
  });

  it('answers why when a package loads but is not the one teamrig knows', async () => {
    const strange = importerOf({ ...BOTH, [NODE_PTY]: { default: { open: () => undefined } } }).importer;
    assert.deepEqual(await loadOverlayPackages(FOLDER, strange), { kind: 'missing', why: `node-pty from ${FOLDER} is not the package teamrig knows` });
    const strangeXterm = importerOf({ ...BOTH, [XTERM_HEADLESS]: { Screen: Terminal } }).importer;
    assert.deepEqual(await loadOverlayPackages(FOLDER, strangeXterm), { kind: 'missing', why: `@xterm/headless from ${FOLDER} is not the package teamrig knows` });
  });

  it('names a thrown value that is no Error as it is', async () => {
    const throwing: ModuleImporter = () => Promise.reject('no access');
    assert.deepEqual(await loadOverlayPackages(FOLDER, throwing), { kind: 'missing', why: `node-pty did not load from ${FOLDER}: no access` });
  });
});

describe('importFromFolder', () => {
  let folder = '';

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), 'teamrig-overlay-'));
    const pkg = join(folder, 'node_modules', 'fake-pkg');
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'fake-pkg', main: 'entry.cjs' }));
    await writeFile(join(pkg, 'entry.cjs'), 'exports.spawn = function spawn() {};\n');
  });

  after(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("imports a CommonJS package from the folder's node_modules, as its package.json names its entry", async () => {
    const loaded = await importFromFolder('fake-pkg', folder);
    assert.ok(typeof loaded === 'object' && loaded !== null && 'default' in loaded);
  });

  it('throws for a package the folder does not hold, never looking past it to teamrig\'s own', async () => {
    await assert.rejects(importFromFolder('typescript', join(folder, 'node_modules', 'fake-pkg')), /Cannot find module/u);
  });

  it("throws for a package only an ancestor's node_modules holds, so no package above the install loads in its place", async () => {
    const inner = join(folder, 'nested', 'install');
    await mkdir(inner, { recursive: true });
    await assert.rejects(importFromFolder('fake-pkg', inner), /Cannot find module/u);
  });
});

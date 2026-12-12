import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { HostSource } from '../composition/host-ports.ts';
import { bareHost } from '../testing/bare-host.ts';
import { SHIPPED_HOST } from '../testing/host.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { ARCHIVE_FORMAT, sha256Hex } from '../ui/archive.ts';
import { INSTALLED_MARK, uiFolder } from '../ui/install.ts';
import type { UiPin } from '../ui/released.ts';
import { taskUiLookOf, uiLookOf } from './status.ts';

const HOME = join('/', 'kit');
const VERSION = '0.77.0';
const MAIN = 'export {};\n';
const ARCHIVE = `${JSON.stringify({ format: ARCHIVE_FORMAT, version: VERSION, interface: '1.0', entry: 'ui/main.js', files: [{ path: 'ui/main.js', text: MAIN }] })}\n`;
const PIN: UiPin = { version: VERSION, url: 'https://releases.example/pane/teamrig-ui.json', sha256: sha256Hex(new TextEncoder().encode(ARCHIVE)) };
const FOLDER = uiFolder(HOME, VERSION, PIN.sha256);

/** The pinned UI's folder as `teamrig ui` leaves it: its one file and the mark holding the archive. */
function installed(extra: Readonly<Record<string, string>> = {}): MemoryFiles {
  return new MemoryFiles({ [join(FOLDER, 'ui', 'main.js')]: MAIN, [join(FOLDER, INSTALLED_MARK)]: ARCHIVE, ...extra });
}

const USER = join('/', 'u');
const PLUGIN_LIST = join(USER, '.claude', 'plugins', 'installed_plugins.json');

/** The host's plugin list holding teamrig and the pane plugins `panes` name, at version 0.9.0 each. */
function listed(panes: readonly string[]): MemoryFiles {
  const install = (name: string) => [{ scope: 'user', installPath: join(USER, 'cache', name), version: name === 'teamrig' ? '0.167.0' : '0.9.0' }];
  const plugins = Object.fromEntries(['teamrig', ...panes].map((name) => [`${name}@teamrig`, install(name)]));
  return new MemoryFiles({ [PLUGIN_LIST]: JSON.stringify({ version: 2, plugins }) });
}

function onHost(files: MemoryFiles, host: HostSource = SHIPPED_HOST) {
  return { files, host, env: {}, platform: 'linux' as const, userHome: USER };
}

describe('taskUiLookOf: the docked pane counts as the task UI (T6964)', () => {
  it('finds the docked pane by its name, teamrig-ui, with no standalone UI installed', async () => {
    assert.deepEqual(await taskUiLookOf(onHost(listed(['teamrig-ui'])), HOME, PIN), { kind: 'docked', plugin: 'teamrig-ui', version: '0.9.0' });
  });

  it('finds the docked pane by its name before the rename, teamrig-pane', async () => {
    assert.deepEqual(await taskUiLookOf(onHost(listed(['teamrig-pane'])), HOME, PIN), { kind: 'docked', plugin: 'teamrig-pane', version: '0.9.0' });
  });

  it('names teamrig-ui where both names are installed', async () => {
    assert.deepEqual(await taskUiLookOf(onHost(listed(['teamrig-pane', 'teamrig-ui'])), HOME, PIN), { kind: 'docked', plugin: 'teamrig-ui', version: '0.9.0' });
  });

  it('checks the standalone UI where the plugin list holds no pane, or there is no list', async () => {
    assert.deepEqual(await taskUiLookOf(onHost(listed([])), HOME, PIN), { kind: 'missing', version: VERSION, why: 'is not installed' });
    assert.deepEqual(await taskUiLookOf(onHost(new MemoryFiles()), HOME, PIN), { kind: 'missing', version: VERSION, why: 'is not installed' });
  });

  it('checks the standalone UI on a host that keeps no plugin list, whatever its files hold', async () => {
    assert.deepEqual(await taskUiLookOf(onHost(listed(['teamrig-ui']), () => bareHost()), HOME, PIN), { kind: 'missing', version: VERSION, why: 'is not installed' });
  });
});

describe('uiLookOf: the setup check of the task UI (T6213)', () => {
  it('finds nothing to check where this teamrig pins no task UI', async () => {
    assert.deepEqual(await uiLookOf({ files: new MemoryFiles() }, HOME, undefined), { kind: 'unreleased' });
  });

  it('names the pinned UI not installed', async () => {
    assert.deepEqual(await uiLookOf({ files: new MemoryFiles() }, HOME, PIN), { kind: 'missing', version: VERSION, why: 'is not installed' });
  });

  it('finds the pinned UI installed as its archive holds it', async () => {
    assert.deepEqual(await uiLookOf({ files: installed() }, HOME, PIN), { kind: 'installed', version: VERSION });
  });

  it('names a file added since the install, as teamrig ui would refuse to start it', async () => {
    const look = await uiLookOf({ files: installed({ [join(FOLDER, 'ui', 'extra.js')]: 'x' }) }, HOME, PIN);
    assert.equal(look.kind, 'missing');
    assert.match(look.kind === 'missing' ? look.why : '', /^changed since its install: .*extra\.js is not one of its files$/);
  });
});

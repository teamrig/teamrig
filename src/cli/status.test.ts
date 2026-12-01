import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { ARCHIVE_FORMAT, sha256Hex } from '../ui/archive.ts';
import { INSTALLED_MARK, uiFolder } from '../ui/install.ts';
import type { UiPin } from '../ui/released.ts';
import { uiLookOf } from './status.ts';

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

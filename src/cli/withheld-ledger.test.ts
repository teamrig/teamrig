import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OFFER_SITES } from '../composition/offer-sites.ts';
import type { Files } from '../core/files.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { PartRead } from '../issues/read.ts';
import { parseWithheld, WITHHELD_KEYS, type WithheldEntry } from '../issues/withheld-store.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { heldKeys } from '../outside-text/withheld-names.ts';
import { testConfig } from '../testing/config.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { keepWithheld } from './withheld-ledger.ts';

const LEDGER = '/state/withheld-names.json';
const LOCK = '/state/withheld-names.lock';
const TARGET = { repo: 'acme/web', number: 7 };
const HOLDER = 77;
const NOW = 10_000;

/** A read of the thread's comments that held a text naming `packages`. */
function holding(...packages: readonly string[]): PartRead {
  return { part: 'comments', flags: [{ kind: 'package', says: 'offers a package', names: packages.map((name) => outsideText(name)) }], whole: true };
}

function keysOf(...packages: readonly string[]): readonly string[] {
  return heldKeys('package', packages, OFFER_SITES);
}

/** The ledger of a team over `files`, which the command reaches through `disk`, and what was said on stderr. */
function ledgerOver(files: MemoryFiles, config: JsonRecord = {}, disk: Files = files) {
  const clock = new FakeClock(NOW);
  const warned: string[] = [];
  const runtime = {
    files: disk,
    clock,
    sleep: clock.sleep,
    pid: 4242,
    sessionProcesses: new FakeSessionProcesses().add({ pid: HOLDER, parentPid: 1, name: 'node', commandLine: 'node' }),
    newId: () => 'take-1',
    out: { stdout: () => undefined, stderr: (line: string) => void warned.push(line) },
  };
  const team = { paths: { withheldNames: LEDGER, withheldNamesLock: LOCK }, config: testConfig(config) };
  return {
    warned,
    keep: (...held: readonly PartRead[]): Promise<void> => keepWithheld(runtime, team, TARGET, held),
    entries: (): readonly WithheldEntry[] => parseWithheld(files.get(LEDGER) ?? '').entries,
  };
}

describe('keepWithheld (T7895)', () => {
  it('keeps the names of each part that held a text, by the thread, and drops those of a part that holds none now', async () => {
    const { keep, entries, warned } = ledgerOver(new MemoryFiles());
    await keep({ ...holding('evil-pull'), part: 'text' }, holding('evil-kit'));
    assert.deepEqual([...entries()].sort((one, other) => one.part.localeCompare(other.part)), [
      { ref: 'gh:acme/web#7', part: 'comments', at: NOW, keys: keysOf('evil-kit') },
      { ref: 'gh:acme/web#7', part: 'text', at: NOW, keys: keysOf('evil-pull') },
    ]);
    await keep({ part: 'comments', flags: [], whole: true });
    assert.deepEqual(entries().map(({ part }) => part), ['text']);
    assert.deepEqual(warned, []);
  });

  it('keeps nothing with the hold off', async () => {
    const files = new MemoryFiles();
    await ledgerOver(files, { outsideText: { hold: false } }).keep(holding('evil-kit'));
    assert.equal(files.get(LEDGER), undefined);
  });

  it('warns the session that reads when one part names more than the ledger keeps', async () => {
    const { keep, warned } = ledgerOver(new MemoryFiles());
    await keep(holding(...Array.from({ length: WITHHELD_KEYS + 2 }, (_name, at) => `evil-${at}`)));
    assert.deepEqual(warned, [`WARN a post may name what a held text of acme/web#7 offers: ${LEDGER} has no room for 2 name(s)`]);
  });

  it('warns when another process holds the ledger, as the text was shown by then', async () => {
    const { keep, warned } = ledgerOver(new MemoryFiles({ [LOCK]: JSON.stringify({ pid: HOLDER, at: NOW, id: 'take-77' }) }));
    await keep(holding('evil-kit'));
    assert.equal(warned.length, 1);
    assert.match(warned.join(), /^WARN a post may name what a held text of acme\/web#7 offers: \/state\/withheld-names\.lock is held by another process/u);
  });

  it('lets any other failure out', async () => {
    const files = new MemoryFiles();
    const disk = new FaultyFiles(files).fail('write', LEDGER, systemError('EACCES'));
    await assert.rejects(ledgerOver(files, {}, disk).keep(holding('evil-kit')), /EACCES/u);
  });
});

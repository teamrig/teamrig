import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { changedContractFiles, readContractFile, RELAY_CONTRACT } from './relay-contract.ts';

describe('the relay contract copy', () => {
  it('is byte for byte the pinned one', () => {
    const changed = changedContractFiles(RELAY_CONTRACT.files, readContractFile);
    assert.deepEqual(changed, [], `copy these from ${RELAY_CONTRACT.repository} and pin its commit and their sha256 in relay-contract.ts`);
  });

  it('names a file once one byte of it changes', () => {
    for (const { path } of RELAY_CONTRACT.files) {
      const edited = (asked: string): Uint8Array => {
        const bytes = Uint8Array.from(readContractFile(asked));
        return asked === path ? Uint8Array.of(...bytes, 0x0a) : bytes;
      };
      assert.deepEqual(changedContractFiles(RELAY_CONTRACT.files, edited), [path]);
    }
  });

  it('holds no file the pin does not name', () => {
    const folder = fileURLToPath(new URL('../relay/contract', import.meta.url));
    const found = readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
    const pinned = RELAY_CONTRACT.files.map((file) => file.path.split('/').at(-1));
    assert.deepEqual(found.sort(), pinned.sort());
  });
});

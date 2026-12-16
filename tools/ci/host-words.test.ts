import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Declarations } from '../../src/composition/loader.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { isCoreFile } from './core-words.ts';
import { OWN_HOST_FOLDERS, hostWords } from './host-words.ts';

describe('host-words', () => {
  it('reads the source files of src outside the host adapters and the fakes', () => {
    assert.equal(isCoreFile('src/rules/places.ts', OWN_HOST_FOLDERS), true);
    assert.equal(isCoreFile('src/adapters/hosts/claude-code/paths.ts', OWN_HOST_FOLDERS), false);
    assert.equal(isCoreFile('src/testing/fake-host.ts', OWN_HOST_FOLDERS), false);
    assert.equal(isCoreFile('src/adapters/connectors/github/index.ts', OWN_HOST_FOLDERS), true, 'a connector is no host: it may not name one');
  });

  it("takes each host's product word from the declared names, one per host", async () => {
    assert.deepEqual(hostWords(await readDeclarations()), ['claude', 'codex', 'antigravity', 'opencode']);
  });

  it('stops on a host declaration the loader refused, which would read as a fall', () => {
    const declarations: Declarations = { hosts: [{ kind: 'refused', id: 'claude-code', notices: ['bad apiVersion'] }], connectors: [], terminals: [] };
    assert.throws(() => hostWords(declarations), /cannot read the name of claude-code \(bad apiVersion\)/);
  });

  it('stops on a host that declares an empty name, which has no word to count', async () => {
    const shipped = (await readDeclarations()).hosts.flatMap((load) => (load.kind === 'loaded' ? [load.value] : []))[0];
    assert.ok(shipped, 'teamrig ships a host declaration');
    const declarations: Declarations = { hosts: [{ kind: 'loaded', id: 'blank', value: { ...shipped, id: 'blank', name: '  ' } }], connectors: [], terminals: [] };
    assert.throws(() => hostWords(declarations), /a host declares an empty name/);
  });
});

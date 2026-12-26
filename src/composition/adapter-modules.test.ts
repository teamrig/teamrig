import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { adapterModuleSpecifiers, importAdapterModule } from './adapter-modules.ts';
import { CONNECTOR_ADAPTERS, HOST_ADAPTERS, TERMINAL_ADAPTERS } from './adapters.ts';
import { importModule } from './loader.ts';

const LOADED_FILES = ['declaration.ts', 'index.ts', 'step-texts.ts'];
const pathOf = (specifier: string): string => fileURLToPath(new URL(specifier, import.meta.url));

describe('the adapter modules (T6807)', () => {
  it('are each file the loader reads of each adapter in the tables, and no other', async () => {
    const folders = [HOST_ADAPTERS, CONNECTOR_ADAPTERS, TERMINAL_ADAPTERS].flatMap((table) => Object.values(table));
    const onDisk = folders.flatMap((folder) => LOADED_FILES.map((file) => `${folder}/${file}`)).filter((specifier) => existsSync(pathOf(specifier)));
    assert.deepEqual([...(await adapterModuleSpecifiers())].sort(), onDisk.sort());
  });

  it('are each imported from the path that names them, written out so a bundler can follow it', () => {
    for (const side of ['hosts', 'connectors', 'terminals']) {
      const rows = readFileSync(pathOf(`../adapters/${side}/modules.ts`), 'utf8').split('\n').filter((line) => line.includes('import('));
      assert.ok(rows.length > 0, side);
      for (const row of rows) {
        assert.match(row, /^ {2}'([^']+)': \(\) => import\('\.\/\1'\),$/u);
      }
    }
  });

  it('load the module itself through the importer teamrig runs with', async () => {
    assert.equal(await importModule('../adapters/connectors/local/declaration.ts'), await import('../adapters/connectors/local/declaration.ts'));
  });

  it('reject a specifier no table lists, though its file is there', async () => {
    for (const specifier of ['../adapters/hosts/no-such-cli/index.ts', '../adapters/hosts/toString', './adapters.ts', 'node:fs']) {
      await assert.rejects(importAdapterModule(specifier), new Error(`Cannot find module ${specifier}: no modules.ts of the adapters lists it`));
    }
  });
});

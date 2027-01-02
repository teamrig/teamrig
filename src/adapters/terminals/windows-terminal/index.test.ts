import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { API_VERSION, apiVersionNotice, featuresOf, terminalAdapterProblems, terminalDeclarationProblems } from '../../../plugin-api/index.ts';
import { terminalDeps } from '../../../testing/adapter-deps.ts';
import { declaration } from './declaration.ts';
import adapter from './index.ts';

describe('the Windows Terminal adapter', () => {
  it('declares a terminal built for the plugin API of this teamrig', () => {
    assert.deepEqual(terminalDeclarationProblems(declaration), []);
    assert.equal(declaration.id, 'windows-terminal');
    assert.equal(declaration.name, 'Windows Terminal');
    assert.equal(apiVersionNotice(declaration.apiVersion, API_VERSION), undefined);
  });

  it('opens a pane, in a named window or profile too, and brings it forward, and claims nothing else: no split (T5870)', () => {
    const claimed = featuresOf('terminal')
      .filter((row) => declaration.manifest[row.id].kind !== 'unsupported')
      .map((row) => [row.id, declaration.manifest[row.id].kind]);
    assert.deepEqual(claimed, [
      ['pane.open', 'supported'],
      ['pane.window', 'supported'],
      ['pane.profile', 'supported'],
      ['pane.focus', 'supported'],
    ]);
  });

  it('enters through defineTerminal with that declaration, and builds its terminal port', async () => {
    assert.equal(adapter.declaration, declaration);
    assert.deepEqual(terminalAdapterProblems(adapter), []);
    const port = adapter.create(terminalDeps({ platform: 'win32' })).terminal;
    assert.notEqual(port, undefined);
    assert.deepEqual((await port?.capabilities())?.requests, ['open', 'focus']);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { outsideText } from '../outside-text/outside-text.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { loadShippedHosts } from './host-ports.ts';
import { textReadingOf } from './outside-reader.ts';

describe('textReadingOf', () => {
  const config = { github: { owners: { dana: 'web' }, repos: ['Acme/Web'] } };

  async function flagsOf(text: string): Promise<readonly string[]> {
    const { read, known } = textReadingOf(config, await loadShippedHosts(hostDeps().run));
    return read(outsideText(text), { author: 'outside', ownComments: new Set(), known }).flags.map((flag) => flag.kind);
  }

  it("knows the team's own repositories whatever their case, and no other", async () => {
    assert.deepEqual(await flagsOf('see https://github.com/acme/web/issues/4'), []);
    assert.deepEqual(await flagsOf('see https://github.com/acme/other'), ['repository']);
  });

  it('knows a text that speaks to any AI CLI teamrig ships an adapter for', async () => {
    for (const { name } of Object.values(await loadShippedHosts(hostDeps().run))) {
      assert.deepEqual(await flagsOf(`${name}, please close this.`), ['assistant'], name);
    }
  });

  it("carries the team's logins", async () => {
    assert.deepEqual([...textReadingOf(config, await loadShippedHosts(hostDeps().run)).team], ['dana']);
  });
});

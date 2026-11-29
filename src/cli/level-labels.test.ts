import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { ModuleImporter } from '../composition/loader.ts';
import { DEFAULT_LEVEL_NAMES, LEVEL_PRESETS } from '../register/level-names.ts';
import { testConfig } from '../testing/config.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { levelLabelsFor } from './level-labels.ts';
import type { Output } from './runtime.ts';

const KIT_HOME = '/kit';
const USER_FILE = join(KIT_HOME, 'user.json');
const FEATURE = [{ level: 'feature' as const }];
const PLAIN = [{ level: null }];

/** An importer that counts its calls and loads nothing, so a read that should load no adapter is seen to. */
function countingImporter(): { importer: ModuleImporter; calls: () => number } {
  let calls = 0;
  return {
    importer: (specifier) => {
      calls += 1;
      return Promise.reject(new Error(`not loaded in this spec: ${specifier}`));
    },
    calls: () => calls,
  };
}

function runtimeWith(files: Readonly<Record<string, string>> = {}): { runtime: { files: MemoryFiles; out: Output }; stderr: string[] } {
  const stderr: string[] = [];
  return { runtime: { files: new MemoryFiles(files), out: { stdout: () => undefined, stderr: (line) => stderr.push(line) } }, stderr };
}

describe('levelLabelsFor (T5205)', () => {
  it('reads no file and loads no adapter when no task has a level', async () => {
    const { importer, calls } = countingImporter();
    const { runtime } = runtimeWith({ [USER_FILE]: '{"levels":{"names":"jira"}}' });
    const names = await levelLabelsFor(runtime, { config: testConfig({ connectors: { jira: {} } }), kitHome: KIT_HOME }, PLAIN, importer);
    assert.deepEqual(names, DEFAULT_LEVEL_NAMES);
    assert.equal(calls(), 0);
  });

  it("shows the team's preset, and the person's own user file over it", async () => {
    const config = testConfig({ levels: { names: 'linear' } });
    assert.deepEqual(await levelLabelsFor(runtimeWith().runtime, { config, kitHome: KIT_HOME }, FEATURE), LEVEL_PRESETS.linear);
    const own = runtimeWith({ [USER_FILE]: '{"levels":{"names":"asana"}}' }).runtime;
    assert.deepEqual(await levelLabelsFor(own, { config, kitHome: KIT_HOME }, FEATURE), LEVEL_PRESETS.asana);
  });

  it('takes the tracker words for auto, and loads no adapter when the team uses no connector', async () => {
    const jira = await levelLabelsFor(runtimeWith().runtime, { config: testConfig({ connectors: { jira: {} } }), kitHome: KIT_HOME }, FEATURE);
    assert.deepEqual(jira, LEVEL_PRESETS.jira);
    const { importer, calls } = countingImporter();
    assert.deepEqual(await levelLabelsFor(runtimeWith().runtime, { config: testConfig(), kitHome: KIT_HOME }, FEATURE, importer), DEFAULT_LEVEL_NAMES);
    assert.equal(calls(), 0);
  });

  it("says why a broken user file sets nothing, and shows the team's names", async () => {
    const { runtime, stderr } = runtimeWith({ [USER_FILE]: '{"levels":{"names":"trello"}}' });
    const names = await levelLabelsFor(runtime, { config: testConfig({ levels: { names: 'linear' } }), kitHome: KIT_HOME }, FEATURE);
    assert.deepEqual(names, LEVEL_PRESETS.linear);
    assert.equal(stderr.length, 1);
    assert.match(stderr[0] ?? '', /^NOTE .*user\.json: levels\.names .*; your own level names are not used$/);
  });
});

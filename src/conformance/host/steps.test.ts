import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostSteps } from '../../plugin-api/index.ts';
import { bind, runCases } from '../contract.ts';
import { STEPS_CONTRACT, type StepsSubject } from './steps.ts';

/** A host whose steps each name what they act on, its plugin update being `update`. */
function stepsWith(updatePlugin: HostSteps['updatePlugin']): StepsSubject {
  return {
    world: { session: 'session-one', plugin: 'plugin-one', marketplace: 'market-one' },
    port: {
      reloadPlugins: ':reload',
      exit: ':quit',
      pluginCommand: (name) => `:${name}`,
      resume: (id) => `host --continue ${id}`,
      updatePlugin,
      updateHost: 'host upgrade',
    },
  };
}

async function outcomeOf(subject: StepsSubject): Promise<string> {
  const results = await runCases(bind({ contract: STEPS_CONTRACT, make: () => subject }).cases.filter((one) => one.id === 'steps.terminal'));
  assert.equal(results.length, 1, 'the contract has no case steps.terminal');
  return results[0]?.outcome.kind ?? 'missing';
}

describe('the steps contract, steps.terminal', () => {
  it('passes a host that updates a plugin from its marketplace, naming both', async () => {
    assert.equal(await outcomeOf(stepsWith((plugin, marketplace) => `host plugin update ${plugin}@${marketplace}`)), 'passed');
  });

  it('passes a host with no plugin marketplace whose update step names only the plugin (T6580)', async () => {
    assert.equal(await outcomeOf(stepsWith((plugin) => `${plugin} kit update --yes, then ${plugin} setup skills --yes`)), 'passed');
  });

  it('fails a host whose update step does not name the plugin', async () => {
    assert.equal(await outcomeOf(stepsWith((_plugin, marketplace) => `host plugin update --from ${marketplace}`)), 'failed');
  });
});

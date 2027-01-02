import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PluginInstall } from '../ports/host/index.ts';
import { paneMove, type PanePluginPort } from './pane-move.ts';

const EVERY: PluginInstall['reach'] = { kind: 'every project' };
const PROJECT: PluginInstall['reach'] = { kind: 'project', path: '/work/app' };

function install(plugin: string, marketplace: string, reach: PluginInstall['reach'] = EVERY): PluginInstall {
  return { key: `${plugin}@${marketplace}`, plugin, marketplace, reach, installPath: `/p/${plugin}`, version: '0.90.0', revision: '' };
}

/** A host holding `installs`, whose marketplace list names each marketplace by the repository it came from. */
function host(installs: readonly PluginInstall[], listed: Readonly<Record<string, string>> = {}): PanePluginPort {
  return {
    installs: () => installs,
    installSteps: (_text, plugin, marketplace, repository) => [Object.values(listed).includes(marketplace) ? ['refresh', marketplace] : ['add', repository], ['install', `${plugin}@${marketplace}`]],
    uninstallSteps: (plugin, marketplace) => [['uninstall', `${plugin}@${marketplace}`]],
    marketplaceFrom: (_text, repositories) => repositories.map((each) => listed[each]).find((each) => each !== undefined),
  };
}

const move = (plugin: PanePluginPort) => paneMove(plugin, '', '');

describe('paneMove', () => {
  it('docks the pane from its marketplace on a machine that has neither', () => {
    const plan = move(host([]));
    assert.deepEqual(plan.steps, [['add', 'teamrig/ui'], ['install', 'teamrig-ui@teamrig-pane']]);
    assert.equal(plan.docksFrom, 'teamrig-pane');
    assert.equal(plan.current, undefined);
  });

  it('goes by the name the machine lists the marketplace by, added from its earlier repository, and installs before it uninstalls', () => {
    const old = install('teamrig-pane', 'teamrig-ui');
    const plan = move(host([old], { 'teamrig/teamrig-pane': 'teamrig-ui' }));
    assert.deepEqual(plan.steps, [['refresh', 'teamrig-ui'], ['install', 'teamrig-ui@teamrig-ui'], ['uninstall', 'teamrig-pane@teamrig-ui']]);
    assert.equal(plan.docksFrom, 'teamrig-ui');
    assert.deepEqual(plan.removes, [old]);
  });

  it("prefers the marketplace of today's repository over one of the earlier repository", () => {
    assert.equal(move(host([], { 'teamrig/teamrig-pane': 'old-one', 'teamrig/ui': 'new-one' })).docksFrom, 'new-one');
  });

  it('has no step where the pane is docked and no old name is left', () => {
    const docked = install('teamrig-ui', 'teamrig-pane');
    assert.deepEqual(move(host([docked])), { steps: [], docksFrom: undefined, removes: [], leaves: [], current: docked });
  });

  it('only uninstalls the old name where the new one already serves every project', () => {
    const plan = move(host([install('teamrig-pane', 'teamrig-pane'), install('teamrig-ui', 'teamrig-pane')]));
    assert.deepEqual(plan.steps, [['uninstall', 'teamrig-pane@teamrig-pane']]);
    assert.equal(plan.docksFrom, undefined);
  });

  it("docks for every project before it removes an old every-project install, whatever one project's own has", () => {
    const plan = move(host([install('teamrig-ui', 'teamrig-pane', PROJECT), install('teamrig-pane', 'teamrig-pane')]));
    assert.deepEqual(plan.steps.slice(-2), [['install', 'teamrig-ui@teamrig-pane'], ['uninstall', 'teamrig-pane@teamrig-pane']]);
    assert.equal(plan.current, undefined);
  });

  it("leaves a project's own old install to the person, also beside an every-project one of the same key", () => {
    const own = install('teamrig-pane', 'teamrig-pane', PROJECT);
    const plan = move(host([install('teamrig-pane', 'teamrig-pane'), own, install('teamrig-ui', 'teamrig-pane')]));
    assert.deepEqual(plan.leaves, [own]);
    assert.deepEqual(plan.steps, [['uninstall', 'teamrig-pane@teamrig-pane']]);
  });

  it('uninstalls a key listed twice once', () => {
    const plan = move(host([install('teamrig-pane', 'teamrig-pane'), install('teamrig-pane', 'teamrig-pane'), install('teamrig-ui', 'teamrig-pane')]));
    assert.deepEqual(plan.steps, [['uninstall', 'teamrig-pane@teamrig-pane']]);
    assert.deepEqual(plan.leaves, []);
  });

  it('leaves every old install to the person on a host that names no way to uninstall, and goes by the catalog name without a lookup', () => {
    const { installs, installSteps } = host([install('teamrig-pane', 'teamrig-pane')]);
    const plan = move({ installs, ...(installSteps === undefined ? {} : { installSteps }) });
    assert.deepEqual(plan.steps, [['add', 'teamrig/ui'], ['install', 'teamrig-ui@teamrig-pane']]);
    assert.equal(plan.leaves.length, 1);
    assert.deepEqual(plan.removes, []);
  });

  it('reads a plugin list of another shape as holding nothing', () => {
    assert.equal(move({ ...host([]), installs: () => undefined }).docksFrom, 'teamrig-pane');
  });
});

import assert from 'node:assert/strict';
import type { HostSteps } from '../../plugin-api/index.ts';
import { defineContract, type ContractCase, type Subject } from '../contract.ts';

/** The names a case puts into the steps: a host session's id, a plugin and its marketplace. */
export interface StepsWorld {
  /** A session id as the host gives it. */
  readonly session: string;
  readonly plugin: string;
  readonly marketplace: string;
}

export type StepsSubject = Subject<HostSteps, StepsWorld>;
export type StepsCase = ContractCase<HostSteps, StepsWorld, 'host'>;

/** A step a notice can quote: some text, on one line. */
function assertStep(step: string, what: string): void {
  assert.notEqual(step.trim(), '', `the step that ${what} is empty`);
  assert.ok(!/[\r\n]/.test(step), `the step that ${what} spans lines`);
}

const CASES: readonly StepsCase[] = [
  {
    id: 'steps.session',
    title: 'names, on one line each, the steps typed in a session to reload its plugins, end it and run a plugin command',
    features: ['plugin.install-update', 'sessions.in-tab'],
    run: ({ port, world }) => {
      assertStep(port.reloadPlugins, 'reloads the plugins');
      assertStep(port.exit, 'ends a session');
      assertStep(port.pluginCommand(world.plugin), "runs a plugin's command");
      assert.notEqual(port.reloadPlugins, port.exit, 'reloading and ending a session share one step');
      assert.ok(port.pluginCommand(world.plugin).includes(world.plugin), `the step that runs ${world.plugin}'s command does not name it`);
    },
  },
  {
    id: 'steps.terminal',
    title: 'names, on one line each, the commands that resume a session, update a plugin and update the host, each naming the session or plugin it acts on',
    features: ['plugin.install-update', 'sessions.resume'],
    run: ({ port, world }) => {
      assertStep(port.resume(world.session), 'resumes a session');
      assert.ok(port.resume(world.session).includes(world.session), `the step that resumes ${world.session} does not name it`);
      const update = port.updatePlugin(world.plugin, world.marketplace);
      assertStep(update, 'updates a plugin');
      // The marketplace is not asked: a host with none (Antigravity CLI) updates a plugin by its own route, and each
      // adapter's own spec holds its exact text.
      assert.ok(update.includes(world.plugin), `the step that updates ${world.plugin} does not name it`);
      assertStep(port.updateHost, 'updates the host');
      assert.notEqual(port.updateHost, update, 'updating the host and the plugin share one step');
    },
  },
  {
    id: 'steps.version',
    title: 'names, when it declares one, its oldest version as x.y.z and reads no running version from variables that name none',
    features: ['plugin.install-update'],
    run: ({ port }) => {
      const floor = port.version;
      if (floor === undefined) {
        return;
      }
      assert.match(floor.minimum, /^\d+\.\d+\.\d+$/, `the oldest version ${JSON.stringify(floor.minimum)} is no x.y.z version`);
      assert.equal(floor.running({}), undefined, 'the running version is read from no variable at all');
    },
  },
  {
    id: 'steps.by-hand',
    title: 'names, when it asks any, the steps a person does by hand after a plugin install, each on one line and none twice',
    features: ['plugin.install-update'],
    run: ({ port, world }) => {
      const steps = port.byHand?.(world.plugin);
      if (steps === undefined) {
        return;
      }
      assert.notEqual(steps.length, 0, 'the host names by-hand steps but lists none: it leaves them out instead');
      steps.forEach((step, index) => assertStep(step, `is done by hand, number ${index + 1},`));
      assert.equal(new Set(steps).size, steps.length, 'a by-hand step is named twice');
    },
  },
];

/** The liars' world: names no liar's fixed answer holds. */
const WORLD: StepsWorld = { session: 'session-one', plugin: 'plugin-one', marketplace: 'market-one' };

/** A liar that claims the port and names nothing: every step is empty. */
export function nothingSteps(): StepsSubject {
  return {
    world: WORLD,
    port: { reloadPlugins: '', exit: '', pluginCommand: () => '', resume: () => '', updatePlugin: () => '', updateHost: '', byHand: () => [] },
  };
}

/** A liar with one fixed step for everything, naming nothing it acts on. */
export function yesSteps(): StepsSubject {
  return {
    world: WORLD,
    port: {
      reloadPlugins: 'do it',
      exit: 'do it',
      pluginCommand: () => 'do it',
      resume: () => 'do it',
      updatePlugin: () => 'do it',
      updateHost: 'do it',
      version: { minimum: 'do it', running: () => 'do it' },
      byHand: () => ['do it', 'do it'],
    },
  };
}

/** What every host's steps port must name for teamrig's notices to tell its person what to type. */
export const STEPS_CONTRACT = defineContract<HostSteps, StepsWorld, 'host'>({
  port: 'steps',
  side: 'host',
  cases: CASES,
  liars: [nothingSteps, yesSteps],
});

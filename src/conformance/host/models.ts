import assert from 'node:assert/strict';
import type { HostModels } from '../../plugin-api/index.ts';
import { defineContract, type ContractCase, type Subject } from '../contract.ts';

/**
 * The models a case needs of the host: names only the host knows. The world never says how the host tells them apart,
 * so a case learns nothing of its families or ids.
 */
export interface ModelsWorld {
  /** A full model id the host runs. */
  readonly model: string;
  /** Another model id the host runs, clearly not `model`: a person asking for one and running the other is told. */
  readonly otherModel: string;
  /** A model id the host cannot place, such as one newer than the host knows. */
  readonly unplaced: string;
}

export type ModelsSubject = Subject<HostModels, ModelsWorld>;
export type ModelsCase = ContractCase<HostModels, ModelsWorld, 'host'>;

/** teamrig's own effort scale, which a host's steps switch between and the lead's default is one of. */
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Names no host takes as a model. */
const NOT_MODELS = ['', 'not a model', 'opus; rm -rf /'] as const;

/** A name a shell on every OS takes for an environment variable. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const CASES: readonly ModelsCase[] = [
  {
    id: 'models.names',
    title: 'takes its aliases, its default name and a full model id, and says why for a name it does not take',
    features: ['sessions.open'],
    run: ({ port, world }) => {
      assert.notEqual(port.defaultName.trim(), '', 'the default name is empty');
      assert.ok(port.aliases.includes(port.defaultName), 'the default name is not among the aliases');
      for (const name of [...port.aliases, world.model, world.otherModel]) {
        assert.equal(port.problemOf(name), undefined, `${name} is refused`);
      }
      for (const name of NOT_MODELS) {
        const problem = port.problemOf(name);
        assert.ok(problem !== undefined && problem.trim() !== '', `${JSON.stringify(name)} is taken as a model`);
      }
    },
  },
  {
    id: 'models.lead-default',
    title: "starts the lead on a model it takes, never the host's own choice, at one of teamrig's effort levels",
    features: ['sessions.open'],
    run: ({ port }) => {
      const { model, effort } = port.leadDefault;
      assert.equal(port.problemOf(model), undefined, `the lead's model ${model} is refused`);
      assert.notEqual(model, port.defaultName, "the lead's model leaves the choice to the host");
      assert.ok(EFFORT_LEVELS.some((level) => level === effort), `the lead's effort ${effort} is not one of ${EFFORT_LEVELS.join(', ')}`);
    },
  },
  {
    id: 'models.other-model',
    title: 'tells a running model that is clearly not the one asked for, and never calls one it cannot place wrong',
    features: ['sessions.open'],
    run: ({ port, world }) => {
      assert.equal(port.isOtherModel(world.model, world.model), false, 'the model asked for is called another');
      assert.equal(port.isOtherModel(world.model, world.otherModel), true, `${world.otherModel} is taken for ${world.model}`);
      assert.equal(port.isOtherModel(world.otherModel, world.model), true, `${world.model} is taken for ${world.otherModel}`);
      assert.equal(port.isOtherModel(world.model, world.unplaced), false, `${world.unplaced}, which the host cannot place, is called wrong`);
    },
  },
  {
    id: 'models.switch-steps',
    title: 'names the step a person types to switch to each model and effort level, each step naming what it switches to',
    features: ['sessions.open'],
    run: ({ port, world }) => {
      for (const model of [world.model, world.otherModel, port.leadDefault.model]) {
        assert.ok(port.switchModelStep(model).includes(model), `the step to ${model} does not name it`);
      }
      assert.notEqual(port.switchModelStep(world.model), port.switchModelStep(world.otherModel), 'two models share one step');
      for (const effort of EFFORT_LEVELS) {
        assert.ok(port.switchEffortStep(effort).includes(effort), `the step to ${effort} effort does not name it`);
      }
      assert.notEqual(port.switchEffortStep('low'), port.switchEffortStep('max'), 'two effort levels share one step');
    },
  },
  {
    id: 'models.ladder',
    title: 'ranks its model families apart, launches each by a name it takes and places there, and leaves its default unplaced',
    features: ['sessions.open'],
    run: ({ port }) => {
      const { ladder } = port;
      if (ladder === undefined) {
        return;
      }
      assert.notEqual(ladder.families.length, 0, 'the ladder has no family');
      const ranks = ladder.families.map(({ rank }) => rank);
      assert.equal(new Set(ranks).size, ranks.length, `two families share a rank: ${ranks.join(', ')}`);
      const names = ladder.families.map(({ name }) => name);
      for (const { name, launchName } of ladder.families) {
        assert.equal(port.problemOf(launchName), undefined, `${name} launches by ${launchName}, which is refused`);
        assert.deepEqual(ladder.placeOf(launchName), { floor: name, ceiling: name }, `${launchName} is not placed in ${name}`);
      }
      assert.equal(ladder.placeOf(port.defaultName), undefined, 'the default name, which the host moves, is placed');
      for (const name of [...port.aliases, ...names]) {
        const place = ladder.placeOf(name);
        if (place !== undefined) {
          assert.ok(names.includes(place.floor) && names.includes(place.ceiling), `${name} is placed in a family the ladder lacks`);
        }
        for (const level of ladder.effortsOf(name) ?? []) {
          assert.ok(EFFORT_LEVELS.some((known) => known === level), `${name} has the effort ${level}, not one of ${EFFORT_LEVELS.join(', ')}`);
        }
      }
    },
  },
  {
    id: 'models.routing-overrides',
    title: 'names each variable that overrides an effort or helper model once, as a variable name, with what it does',
    features: ['sessions.open'],
    run: ({ port }) => {
      const variables = port.routingOverrides.map(({ variable }) => variable);
      for (const { variable, effect } of port.routingOverrides) {
        assert.match(variable, VARIABLE_NAME, `${JSON.stringify(variable)} is no environment variable name`);
        assert.notEqual(effect('high').trim(), '', `${variable} says nothing of what it does`);
      }
      assert.equal(new Set(variables).size, variables.length, `a variable is named twice: ${variables.join(', ')}`);
    },
  },
];

/** The liars' world: ids no liar's fixed answer equals. */
const WORLD: ModelsWorld = { model: 'model-one', otherModel: 'model-two', unplaced: 'model-unknown' };

/** A liar that claims the port and knows nothing: it takes no name, tells no model apart and names no step. */
export function nothingModels(): ModelsSubject {
  return {
    world: WORLD,
    port: {
      routingOverrides: [],
      defaultName: '',
      aliases: [],
      problemOf: () => 'expected nothing',
      leadDefault: { model: '', effort: '' },
      isOtherModel: () => false,
      switchModelStep: () => '',
      switchEffortStep: () => '',
      switchNoteOf: () => undefined,
    },
  };
}

/**
 * A liar that says yes to all: it takes every name, calls every running model another, has one fixed step, names
 * one variable twice, and ranks two families alike, placing every name, its default among them, in one.
 */
export function yesModels(): ModelsSubject {
  return {
    world: WORLD,
    port: {
      ladder: {
        families: [
          { name: 'any', rank: 1, launchName: 'any' },
          { name: 'other', rank: 1, launchName: 'any' },
        ],
        placeOf: () => ({ floor: 'any', ceiling: 'any' }),
        effortsOf: () => ['any'],
      },
      routingOverrides: [
        { kind: 'effort', variable: 'ANY', effect: () => 'always' },
        { kind: 'model', variable: 'ANY', effect: () => 'always' },
      ],
      defaultName: 'any',
      aliases: ['any'],
      problemOf: () => undefined,
      leadDefault: { model: 'any', effort: 'any' },
      isOtherModel: () => true,
      switchModelStep: () => 'switch',
      switchEffortStep: () => 'switch',
      switchNoteOf: () => 'always',
    },
  };
}

/** What every host's models port must do with the names a session's launch holds and the steps that switch it. */
export const MODELS_CONTRACT = defineContract<HostModels, ModelsWorld, 'host'>({
  port: 'models',
  side: 'host',
  cases: CASES,
  liars: [nothingModels, yesModels],
});

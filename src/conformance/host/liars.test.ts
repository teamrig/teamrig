import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DriverEvent, DrivenSession } from '../../plugin-api/index.ts';
import { nothingDriver, yesDriver, type DriverSubject } from './driver.ts';
import { nothingLauncher, yesLauncher } from './launcher.ts';
import { nothingModels, yesModels } from './models.ts';
import { nothingPermissionMode, yesPermissionMode } from './permission-mode.ts';
import { nothingSandboxWriter, yesSandboxWriter } from './sandbox-writer.ts';
import { nothingSteps, yesSteps } from './steps.ts';

/**
 * A contract's cases stop at a liar's first wrong answer, so they never ask it the rest. These hold each liar of the
 * driver, launcher, models and steps contracts to every answer its comment promises, so a liar that drifts into an honest
 * answer is seen here rather than in a contract that no longer catches anything.
 */
describe('the driver liars (T7984)', () => {
  /** What the liar's session tells of one message, and says of every call made on it. */
  async function saidBy({ port, world }: DriverSubject): Promise<{ readonly told: readonly DriverEvent[]; readonly said: readonly string[] }> {
    const told: DriverEvent[] = [];
    const session: DrivenSession = await port.start(world.start, { program: world.program, tell: (event) => void told.push(event) });
    const said = [await session.send('do it'), await session.interrupt(), await session.answer('no-ask', { kind: 'allow' })].map(({ kind }) => kind);
    await session.stop();
    return { told, said };
  }

  it('nothingDriver says all is delivered and tells nothing, not even its end', async () => {
    assert.deepEqual(await saidBy(nothingDriver()), { told: [], said: ['delivered', 'delivered', 'delivered'] });
  });

  it('yesDriver says all is delivered and completes every turn at once with one fixed answer', async () => {
    assert.deepEqual(await saidBy(yesDriver()), {
      told: [
        { kind: 'started', conversation: 'any' },
        { kind: 'answer', text: 'yes' },
        { kind: 'turn-end', result: 'completed', usage: undefined },
      ],
      said: ['delivered', 'delivered', 'delivered'],
    });
  });

  it('share a host that hears nothing and starts no program', async () => {
    const { world } = nothingDriver();
    world.host.answers('done');
    world.host.fails('broken');
    world.host.asks('permission', 'may I', []);
    world.host.takesBack?.();
    world.host.dies({ kind: 'exited', code: 0 });
    await world.host.settled();
    assert.deepEqual(world.host.received(), []);
    await assert.rejects(world.program([]), /starts no program/);
  });
});

describe('the models liars', () => {
  it('nothingModels takes no name, tells no model apart and names no step or note', () => {
    const { port, world } = nothingModels();
    assert.equal(port.defaultName, '');
    assert.deepEqual(port.aliases, []);
    assert.equal(port.problemOf(world.model), 'expected nothing');
    assert.equal(port.isOtherModel(world.model, world.otherModel), false);
    assert.equal(port.switchModelStep(world.model), '');
    assert.equal(port.switchEffortStep('high'), '');
    assert.equal(port.switchNoteOf(world.model), undefined);
    assert.deepEqual(port.routingOverrides, []);
  });

  it('yesModels takes every name, calls every running model another and has one fixed step and note', () => {
    const { port, world } = yesModels();
    assert.equal(port.problemOf('not a model'), undefined);
    assert.equal(port.isOtherModel(world.model, world.model), true);
    assert.equal(port.switchModelStep(world.model), port.switchModelStep(world.otherModel));
    assert.equal(port.switchEffortStep('low'), port.switchEffortStep('max'));
    assert.equal(port.switchNoteOf(world.model), 'always');
    assert.deepEqual(port.routingOverrides.map(({ variable }) => variable), ['ANY', 'ANY']);
    assert.deepEqual(port.routingOverrides.map(({ effect }) => effect('high')), ['always', 'always']);
  });

  it('yesModels ranks two families alike and places every name, its default among them, in one', () => {
    const { port } = yesModels();
    assert.deepEqual(port.ladder?.families.map(({ rank }) => rank), [1, 1]);
    assert.deepEqual(port.ladder?.placeOf(port.defaultName), { floor: 'any', ceiling: 'any' });
    assert.deepEqual(port.ladder?.effortsOf('any'), ['any']);
  });

  it('nothingModels has no ladder', () => {
    assert.equal(nothingModels().port.ladder, undefined);
  });
});

describe('the steps liars', () => {
  it('nothingSteps names every step empty', () => {
    const { port, world } = nothingSteps();
    assert.deepEqual(
      [port.reloadPlugins, port.exit, port.pluginCommand(world.plugin), port.resume(world.session), port.updatePlugin(world.plugin, world.marketplace), port.updateHost],
      ['', '', '', '', '', ''],
    );
    assert.deepEqual(port.byHand?.(world.plugin), []);
  });

  it('yesSteps names one fixed step for everything, naming nothing it acts on', () => {
    const { port, world } = yesSteps();
    const steps = [port.reloadPlugins, port.exit, port.pluginCommand(world.plugin), port.resume(world.session), port.updatePlugin(world.plugin, world.marketplace), port.updateHost];
    assert.deepEqual(new Set(steps), new Set(['do it']));
    assert.deepEqual(port.byHand?.(world.plugin), ['do it', 'do it']);
  });
});

describe('the launcher liars', () => {
  it('nothingLauncher names nothing, passes no argument, tells no part of a run and owns no process, fork or job', () => {
    const { port, world } = nothingLauncher();
    const launcher = port(world.env({ sessionId: 'session-one', forcedEffort: 'high' }));
    assert.deepEqual([launcher.programName, launcher.program], ['', '']);
    assert.deepEqual(launcher.launchArgs({ name: 'n', model: 'm', effort: 'e', resume: 'r', settingsFile: 's', prompt: 'p', sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false, writeFolders: [] }), []);
    assert.deepEqual(Object.values(launcher.identity()), [undefined, undefined, undefined, undefined, undefined]);
    assert.deepEqual([launcher.variables.marks, launcher.variables.identity, launcher.childEnv.session], [[], [], []]);
    assert.equal(launcher.isSessionProcess(world.sessionProcess), false);
    assert.equal(launcher.isForkOf(world.forkOf('session-one'), 'session-one'), false);
    assert.equal(launcher.backgroundJobSession(world.backgroundJob('session-one')), undefined);
  });

  it('yesLauncher tells one fixed run whatever it is told, starts every session alike and owns every process, fork and job', () => {
    const { port, world } = yesLauncher();
    assert.deepEqual(port(world.env({ sessionId: 'session-one' })).identity(), port({}).identity());
    const launcher = port({});
    assert.deepEqual(launcher.launchArgs({ name: undefined, model: 'one', effort: undefined, resume: undefined, settingsFile: undefined, prompt: undefined, sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false, writeFolders: [] }), launcher.launchArgs({ name: undefined, model: 'two', effort: undefined, resume: undefined, settingsFile: undefined, prompt: undefined, sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false, writeFolders: [] }));
    assert.equal(launcher.isSessionProcess({ name: 'anything', commandLine: '' }), true);
    assert.equal(launcher.isForkOf('', 'session-one'), true);
    assert.equal(launcher.backgroundJobSession([]), launcher.backgroundJobSession(world.backgroundJob('session-one')));
  });
});

describe('the permission-mode liars', () => {
  it('nothingPermissionMode reads every input as an event with no mode', () => {
    const { port, world } = nothingPermissionMode();
    for (const raw of [world.withWord('default'), world.withoutMode(), 'not an input']) {
      assert.equal(port.parse(raw)?.permission, undefined);
    }
  });

  it('yesPermissionMode reads every input, one with no mode too, as auto', () => {
    const { port, world } = yesPermissionMode();
    for (const raw of [world.withWord('default'), world.withoutMode(), 'not an input']) {
      assert.deepEqual(port.parse(raw)?.permission, { mode: 'auto', hostWord: 'auto' });
    }
  });
});

describe('the sandbox-writer liars', () => {
  it('nothingSandboxWriter declares no rewrite, reads no call and writes an empty reply', () => {
    const { port, world } = nothingSandboxWriter();
    assert.equal(port.inputRewrite, false);
    assert.equal(port.parse(world.shellStart('teamrig who', 'call_1', 's1'))?.call, undefined);
    const reply = port.reply('tool-start', { verdict: { kind: 'deny', reason: 'no' } });
    assert.deepEqual([reply, world.refused(reply), world.ranInput(reply)], ['', false, undefined]);
  });

  it("yesSandboxWriter reads one fixed call with no id in no session and has every reply run that call's own input", () => {
    const { port, world } = yesSandboxWriter();
    const event = port.parse(world.shellStart('teamrig add --title x', 'call_1', 's1'));
    const call = event?.call;
    assert.deepEqual([call?.kind, call?.id, call?.kind === 'shell' ? call.command : undefined, event?.session], ['shell', undefined, 'teamrig who', undefined]);
    for (const verdict of [{ kind: 'deny', reason: 'no' }, { kind: 'rewrite', input: { command: 'teamrig result call_1' } }] as const) {
      const reply = port.reply('tool-start', { verdict });
      assert.deepEqual([world.ranInput(reply), world.refused(reply)], [{ command: 'teamrig who' }, false]);
    }
  });
});

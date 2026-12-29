import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testConfig } from '../testing/config.ts';
import {
  describeLaunch,
  describeRestriction,
  isApprovalWord,
  isDefaultModel,
  isEffort,
  isModel,
  isSandboxName,
  isTerminalName,
  launchModelKey,
  launchModelProblem,
  launchOf,
  MODEL_NAME_MAX_LENGTH,
  ownLaunchOf,
  restrictionOf,
  sessionTerminalOf,
  terminalOf,
} from './launch.ts';
import type { LaunchConfig } from './types.ts';

/** A host's lead default, as the CLI hands it in (src/cli/host.ts `leadLaunchOf`). */
const LEAD_DEFAULT: LaunchConfig = { model: 'opus', effort: 'xhigh' };

describe('isModel', () => {
  it("takes any host's model names: aliases, full ids with a date, provider or version part, and a window suffix", () => {
    for (const name of ['default', 'opus', 'best[1m]', 'claude-opus-5-5', 'claude-opus-4-1@20250805', 'claude-3.7-sonnet', 'gpt-5', 'Opus', 'openai/gpt-5:latest', 'llama3_70b']) {
      assert.equal(isModel(name), undefined, name);
    }
  });

  it('refuses a space, a leading mark, a window suffix in capitals, an empty name and one past the length cap', () => {
    for (const model of ['claude-opus 5', '-x', '[1m]', 'a[1M]', '', 'a'.repeat(MODEL_NAME_MAX_LENGTH + 1)]) {
      assert.match(isModel(model) ?? '', /^expected a model name: a letter or digit, then letters, digits or \. _ @ : \/ -, at most 100 characters$/, model);
    }
    assert.equal(isModel('a'.repeat(MODEL_NAME_MAX_LENGTH)), undefined);
  });
});

describe('launchModelProblem', () => {
  const host = { modelProblem: (model: string) => (model === 'gpt-5' ? 'not run here' : undefined) };

  it("gives the host's refusal of a launch's model, and nothing for one it runs", () => {
    assert.equal(launchModelProblem({ model: 'gpt-5', effort: 'high' }, host), 'not run here');
    assert.equal(launchModelProblem({ model: 'opus' }, host), undefined);
  });

  it('never asks the host about the default model, which is its own', () => {
    const refusesAll = { modelProblem: () => 'refused' };
    assert.equal(launchModelProblem({}, refusesAll), undefined);
    assert.equal(launchModelProblem({ model: 'default' }, refusesAll), undefined);
  });
});

describe('isEffort', () => {
  it('takes the five effort levels and refuses anything else', () => {
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) {
      assert.equal(isEffort(level), undefined, level);
    }
    assert.equal(isEffort('auto'), 'expected one of low, medium, high, xhigh, max');
    assert.equal(isEffort('High'), 'expected one of low, medium, high, xhigh, max');
  });
});

describe('launchOf', () => {
  it("starts the lead on the host's lead default when nothing is set", () => {
    assert.deepEqual(launchOf(testConfig(), 'lead', LEAD_DEFAULT), { model: 'opus', effort: 'xhigh' });
  });

  it('leaves the lead to the host when the host gives no lead default', () => {
    assert.deepEqual(launchOf(testConfig(), 'lead', {}), {});
    assert.deepEqual(launchOf(testConfig({ launch: { lead: { effort: 'max' } } }), 'lead', {}), { effort: 'max' });
  });

  it('lets the lead set each key on its own and keeps the default for the other', () => {
    assert.deepEqual(launchOf(testConfig({ launch: { lead: { model: 'best' } } }), 'lead', LEAD_DEFAULT), { model: 'best', effort: 'xhigh' });
    assert.deepEqual(launchOf(testConfig({ launch: { lead: { effort: 'max' } } }), 'lead', LEAD_DEFAULT), { model: 'opus', effort: 'max' });
    assert.deepEqual(launchOf(testConfig({ launch: { lead: { model: 'default', effort: 'high' } } }), 'lead', LEAD_DEFAULT), { model: 'default', effort: 'high' });
  });

  it('leaves the other sessions to Claude Code unless they are set', () => {
    const config = testConfig({ launch: { alpha: { model: 'sonnet', effort: 'medium' } } });
    assert.deepEqual(launchOf(config, 'alpha', LEAD_DEFAULT), { model: 'sonnet', effort: 'medium' });
    assert.deepEqual(launchOf(config, 'bravo', LEAD_DEFAULT), {});
  });

  it('never reads an id from the object prototype', () => {
    assert.deepEqual(launchOf(testConfig(), 'constructor', LEAD_DEFAULT), {});
  });

  it("fills each key a session leaves unset with the team's, its own value first", () => {
    const open = { model: 'sonnet', effort: 'medium' };
    assert.deepEqual(launchOf(testConfig({ open }), 'bravo', LEAD_DEFAULT), open, 'no entry at all');
    assert.deepEqual(launchOf(testConfig({ open, launch: { alpha: { model: 'haiku' } } }), 'alpha', LEAD_DEFAULT), { model: 'haiku', effort: 'medium' });
    assert.deepEqual(launchOf(testConfig({ open, launch: { alpha: { effort: 'max' } } }), 'alpha', LEAD_DEFAULT), { model: 'sonnet', effort: 'max' });
    assert.deepEqual(launchOf(testConfig({ open: { effort: 'low' } }), 'bravo', LEAD_DEFAULT), { effort: 'low' }, 'one key alone');
  });

  it("keeps a session on its host's own model when its entry says default, over the team's model", () => {
    const config = testConfig({ open: { model: 'sonnet' }, launch: { alpha: { model: 'default' } } });
    assert.deepEqual(launchOf(config, 'alpha', LEAD_DEFAULT), { model: 'default' });
  });

  it("starts the lead on the team's values over the host's lead default, each key on its own", () => {
    assert.deepEqual(launchOf(testConfig({ open: { model: 'sonnet', effort: 'medium' } }), 'lead', LEAD_DEFAULT), { model: 'sonnet', effort: 'medium' });
    assert.deepEqual(launchOf(testConfig({ open: { effort: 'high' } }), 'lead', LEAD_DEFAULT), { model: 'opus', effort: 'high' });
    assert.deepEqual(launchOf(testConfig({ open: { model: 'sonnet' }, launch: { lead: { model: 'haiku' } } }), 'lead', LEAD_DEFAULT), { model: 'haiku', effort: 'xhigh' });
    assert.deepEqual(launchOf(testConfig(), 'lead', LEAD_DEFAULT), LEAD_DEFAULT, 'neither set');
  });
});

describe('launchModelKey', () => {
  it("names the session's own key when it sets a model, else the team's", () => {
    const config = testConfig({ open: { model: 'sonnet' }, launch: { alpha: { model: 'haiku' }, bravo: { effort: 'low' } } });
    assert.equal(launchModelKey(config, 'alpha'), 'launch.alpha.model');
    assert.equal(launchModelKey(config, 'bravo'), 'open.model');
    assert.equal(launchModelKey(testConfig(), 'bravo'), 'launch.bravo.model', 'no team model: the key that would set one');
  });
});

describe('ownLaunchOf', () => {
  it("is what the config itself sets for the session, without the lead's defaults (T2440)", () => {
    const config = testConfig({ launch: { lead: { effort: 'high' }, alpha: { model: 'sonnet' } } });
    assert.deepEqual(ownLaunchOf(config, 'lead'), { effort: 'high' });
    assert.deepEqual(ownLaunchOf(config, 'alpha'), { model: 'sonnet' });
    assert.deepEqual(ownLaunchOf(testConfig(), 'lead'), {});
    assert.deepEqual(ownLaunchOf(testConfig(), 'constructor'), {});
  });
});

describe('terminalOf', () => {
  it("is the session's own terminal, else the team's open.terminal, never one read off the prototype (T5093)", () => {
    const config = testConfig({ open: { terminal: 'tmux' }, launch: { alpha: { terminal: 'headless' }, bravo: { effort: 'high' } } });
    assert.equal(terminalOf(config, 'alpha'), 'headless');
    assert.equal(terminalOf(config, 'bravo'), 'tmux');
    assert.equal(terminalOf(config, 'constructor'), 'tmux');
    assert.equal(terminalOf(testConfig(), 'alpha'), 'auto');
  });
});

describe('sessionTerminalOf', () => {
  const config = testConfig({ open: { terminal: 'tmux', terminalHost: 'term' }, launch: { alpha: { terminal: 'headless' }, bravo: { effort: 'high' } } });

  it("is the team's outside terminal host, with the terminal beside it, for a session nothing else places", () => {
    assert.deepEqual(sessionTerminalOf(config, 'bravo'), { terminal: 'tmux', terminalHost: 'term' });
    assert.deepEqual(sessionTerminalOf(config, 'constructor'), { terminal: 'tmux', terminalHost: 'term' });
  });

  it("lets the session's own terminal, and before it the one asked for, win over the host", () => {
    assert.deepEqual(sessionTerminalOf(config, 'alpha'), { terminal: 'headless', terminalHost: undefined });
    assert.deepEqual(sessionTerminalOf(config, 'bravo', 'auto'), { terminal: 'auto', terminalHost: undefined });
    assert.deepEqual(sessionTerminalOf(config, 'alpha', 'print'), { terminal: 'print', terminalHost: undefined });
  });

  it('names no host for a team that sets none', () => {
    assert.deepEqual(sessionTerminalOf(testConfig(), 'alpha'), { terminal: 'auto', terminalHost: undefined });
  });
});

describe('isTerminalName', () => {
  it('takes every terminal teamrig opens and refuses any other name', () => {
    assert.equal(isTerminalName('headless'), undefined);
    assert.match(isTerminalName('xterm') ?? '', /^expected one of auto, tmux, .*, headless, print$/);
  });
});

describe('isDefaultModel', () => {
  it('is true only for no model or the default alias', () => {
    assert.equal(isDefaultModel(undefined), true);
    assert.equal(isDefaultModel('default'), true);
    assert.equal(isDefaultModel('best'), false);
  });
});

describe('describeLaunch', () => {
  it('names the model and the effort, or says each is the default', () => {
    assert.equal(describeLaunch({ model: 'best', effort: 'xhigh' }), 'model best at xhigh effort');
    assert.equal(describeLaunch({ model: 'sonnet' }), 'model sonnet at the default effort');
    assert.equal(describeLaunch({ effort: 'high' }), 'the default model at high effort');
    assert.equal(describeLaunch({ model: 'default', effort: 'low' }), 'the default model at low effort');
    assert.equal(describeLaunch({}), 'the default model and effort');
  });
});

describe('restrictionOf', () => {
  it("takes each part from the session's own entry, else the team's, and leaves a part neither sets to the host (T6012)", () => {
    const config = testConfig({ open: { restriction: { sandbox: 'workspace-write', approval: 'on-request', sessions: { alpha: { sandbox: 'read-only' }, bravo: { approval: 'never' } } } } });
    assert.deepEqual(restrictionOf(config, 'alpha'), { sandbox: 'read-only', approval: 'on-request' });
    assert.deepEqual(restrictionOf(config, 'bravo'), { sandbox: 'workspace-write', approval: 'never' });
    assert.deepEqual(restrictionOf(config, 'lead'), { sandbox: 'workspace-write', approval: 'on-request' });
    assert.deepEqual(restrictionOf(testConfig({ open: { restriction: { sessions: { alpha: { approval: 'never' } } } } }), 'alpha'), { approval: 'never' });
    assert.deepEqual(restrictionOf(testConfig(), 'alpha'), {});
    const network = testConfig({ open: { restriction: { network: true, sessions: { alpha: { network: false } } } } });
    assert.deepEqual(restrictionOf(network, 'alpha'), { network: false });
    assert.deepEqual(restrictionOf(network, 'bravo'), { network: true });
  });

  it('never reads an id from the object prototype', () => {
    const config = testConfig({ open: { restriction: { sandbox: 'read-only', sessions: {} } } });
    assert.deepEqual(restrictionOf(config, 'constructor'), { sandbox: 'read-only' });
    assert.deepEqual(restrictionOf(config, '__proto__'), { sandbox: 'read-only' });
  });
});

describe('describeRestriction', () => {
  it('names each part set for the Starting line, and is empty when neither is', () => {
    assert.equal(describeRestriction({ sandbox: 'read-only', approval: 'never' }), ', under sandbox read-only and approval never');
    assert.equal(describeRestriction({ sandbox: 'none' }), ', under sandbox none');
    assert.equal(describeRestriction({ approval: 'on-request' }), ', under approval on-request');
    assert.equal(describeRestriction({}), '');
  });
});

describe('isSandboxName', () => {
  it("takes teamrig's three sandboxes and refuses a host's own spelling", () => {
    for (const sandbox of ['read-only', 'workspace-write', 'none']) {
      assert.equal(isSandboxName(sandbox), undefined, sandbox);
    }
    assert.equal(isSandboxName('danger-full-access'), 'expected one of read-only, workspace-write, none');
  });
});

describe('isApprovalWord', () => {
  it('takes a lowercase word with hyphens up to 40 characters, and refuses capitals, spaces, a leading hyphen or a longer word', () => {
    for (const approval of ['never', 'on-request', 'untrusted', 'a'.repeat(40)]) {
      assert.equal(isApprovalWord(approval), undefined, approval);
    }
    for (const approval of ['On-Request', 'on request', '-never', '', 'a'.repeat(41), 'never2']) {
      assert.match(isApprovalWord(approval) ?? '', /lowercase letters and hyphens/, approval);
    }
  });
});

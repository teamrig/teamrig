import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { budgetSetupAct } from '../cli/commands/budget-setup.ts';
import { configSetAct } from '../cli/commands/config.ts';
import { connectorRemoveAct } from '../cli/commands/connector.ts';
import { rolesGrantAct, rolesRevokeAct } from '../cli/commands/roles.ts';
import { ownerActChange } from './claims.ts';

describe('ownerActChange', () => {
  it('reads config set as the one key and the text it was set to', () => {
    assert.deepEqual(ownerActChange(configSetAct('owner.proof.mode', 'required')), {
      kind: 'settings',
      sets: [{ path: 'owner.proof.mode', text: 'required' }],
    });
  });

  it('reads config set --unset as the key unset', () => {
    assert.deepEqual(ownerActChange(configSetAct('owner.proof.mode', undefined)), {
      kind: 'settings',
      sets: [{ path: 'owner.proof.mode', text: undefined }],
    });
  });

  it('reads budget setup with no flag as the policy turned on and nothing else claimed', () => {
    assert.deepEqual(ownerActChange(budgetSetupAct({ enabled: true })), { kind: 'settings', sets: [{ path: 'budget.enabled', text: 'true' }] });
  });

  it('reads every budget setup flag as the key it sets', () => {
    const act = budgetSetupAct({ enabled: false, overAction: 'ask-lead', escalate: 'session-and-fleet', quiet: { startUtc: '22:30', endUtc: '05:00' }, quietAction: 'block' });
    assert.deepEqual(ownerActChange(act), {
      kind: 'settings',
      sets: [
        { path: 'budget.enabled', text: 'false' },
        { path: 'budget.overAction', text: 'ask-lead' },
        { path: 'budget.escalate', text: 'session-and-fleet' },
        { path: 'budget.quietHours.startUtc', text: '22:30' },
        { path: 'budget.quietHours.endUtc', text: '05:00' },
        { path: 'budget.quietHours.action', text: 'block' },
      ],
    });
  });

  it('reads --quiet off as the three quiet-hours keys unset', () => {
    assert.deepEqual(ownerActChange(budgetSetupAct({ enabled: true, quiet: 'off' })), {
      kind: 'settings',
      sets: [
        { path: 'budget.enabled', text: 'true' },
        { path: 'budget.quietHours.startUtc', text: undefined },
        { path: 'budget.quietHours.endUtc', text: undefined },
        { path: 'budget.quietHours.action', text: undefined },
      ],
    });
  });

  it('reads --quiet-action alone as the action only, the window kept as it was', () => {
    assert.deepEqual(ownerActChange(budgetSetupAct({ enabled: true, quietAction: 'warn' })), {
      kind: 'settings',
      sets: [
        { path: 'budget.enabled', text: 'true' },
        { path: 'budget.quietHours.action', text: 'warn' },
      ],
    });
  });

  it('reads roles grant by session id, with and without commands, and to the whole team', () => {
    assert.deepEqual(ownerActChange(rolesGrantAct('ship', { kind: 'session', id: 's-1' }, ['queue ship', 'queue merge'])), {
      kind: 'grant',
      role: 'ship',
      holder: 's-1',
      commands: ['queue ship', 'queue merge'],
    });
    assert.deepEqual(ownerActChange(rolesGrantAct('ship', { kind: 'session', id: 's-2' }, [])), { kind: 'grant', role: 'ship', holder: 's-2', commands: [] });
    assert.deepEqual(ownerActChange(rolesGrantAct('ship', { kind: 'team' }, [])), { kind: 'grant', role: 'ship', holder: 'team', commands: [] });
  });

  it('reads roles revoke of one holder and of the whole role', () => {
    assert.deepEqual(ownerActChange(rolesRevokeAct('ship', 's-1')), { kind: 'revoke', role: 'ship', holder: 's-1' });
    assert.deepEqual(ownerActChange(rolesRevokeAct('ship', undefined)), { kind: 'revoke', role: 'ship', holder: undefined });
  });

  it('reads connector remove as the one section removed', () => {
    assert.deepEqual(ownerActChange(connectorRemoveAct('jira')), { kind: 'connector-remove', id: 'jira' });
  });

  it('claims nothing for an act this teamrig does not write, or one out of form', () => {
    for (const act of [
      ['connector', 'remove'],
      ['connector', 'remove', 'jira', 'extra'],
      ['connector', 'drop', 'jira'],
      ['config', 'unset', 'owner.proof.mode'],
      ['config', 'set', 'owner.proof.mode'],
      ['config', 'set', 'owner.proof.mode', 'required', 'extra'],
      ['budget', 'setup', '--daily', '5'],
      ['budget', 'setup', '--over'],
      ['budget', 'setup', '--over', 'warn', '--over', 'block'],
      ['budget', 'setup', '--quiet', '22:30'],
      ['budget', 'setup', '--quiet', '-05:00'],
      ['roles', 'grant', 'ship'],
      ['roles', 'grant', 'ship', '--holder', 's-1', '--commands'],
      ['roles', 'grant', 'ship', '--who', 's-1'],
      ['roles', 'revoke'],
      ['roles', 'revoke', 'ship', '--holder'],
      ['pr', 'approve', 'T1'],
      [],
    ]) {
      assert.equal(ownerActChange(act), undefined, act.join(' '));
    }
  });
});

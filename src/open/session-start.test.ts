import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sessionStartOf, unpassedRestriction } from './session-start.ts';
import type { StartRestrictions } from '../ports/host/index.ts';

const REST = { name: 'app-alpha', resume: undefined, settingsFile: undefined, prompt: 'Go on' };

const UNSET = { sandbox: undefined, approval: undefined, network: undefined };

describe('sessionStartOf', () => {
  it('names the model and the effort that are set, with what the start adds', () => {
    assert.deepEqual(sessionStartOf({ model: 'best', effort: 'xhigh' }, {}, REST), { ...REST, ...UNSET, model: 'best', effort: 'xhigh' });
    assert.deepEqual(sessionStartOf({ model: 'claude-opus-5-5[1m]' }, {}, REST), { ...REST, ...UNSET, model: 'claude-opus-5-5[1m]', effort: undefined });
    const resumed = { name: 'app-alpha', resume: 'abc', settingsFile: '/state/launch/alpha.settings.json', prompt: undefined };
    assert.deepEqual(sessionStartOf({ effort: 'low' }, {}, resumed), { ...resumed, ...UNSET, model: undefined, effort: 'low' });
  });

  it("names no model for an unset one or teamrig's own default word, which no host knows", () => {
    assert.deepEqual(sessionStartOf({}, {}, REST), { ...REST, ...UNSET, model: undefined, effort: undefined });
    assert.deepEqual(sessionStartOf({ model: 'default', effort: 'high' }, {}, REST), { ...REST, ...UNSET, model: undefined, effort: 'high' });
  });

  it('carries the sandbox and the approval the restriction sets, and neither it leaves unset', () => {
    assert.deepEqual(sessionStartOf({}, { sandbox: 'workspace-write', approval: 'on-request' }, REST), {
      ...REST,
      model: undefined,
      effort: undefined,
      sandbox: 'workspace-write',
      approval: 'on-request',
      network: undefined,
    });
    assert.deepEqual(sessionStartOf({}, { approval: 'never' }, REST), { ...REST, model: undefined, effort: undefined, sandbox: undefined, approval: 'never', network: undefined });
    assert.deepEqual(sessionStartOf({}, { sandbox: 'workspace-write', network: false }, REST), { ...REST, ...UNSET, model: undefined, effort: undefined, sandbox: 'workspace-write', network: false });
  });
});

describe('unpassedRestriction', () => {
  const CODEX_LIKE: StartRestrictions = { sandboxes: ['read-only', 'workspace-write', 'none'], approvals: ['on-request', 'never'] };

  it('names nothing when the restriction is unset, whatever the host passes', () => {
    assert.deepEqual(unpassedRestriction({}, undefined), []);
    assert.deepEqual(unpassedRestriction({}, CODEX_LIKE), []);
  });

  it('names nothing when the host passes each part set', () => {
    assert.deepEqual(unpassedRestriction({ sandbox: 'read-only', approval: 'never' }, CODEX_LIKE), []);
  });

  it('names each set part to a launcher that declares no restrictions, so the start fails closed', () => {
    assert.deepEqual(unpassedRestriction({ sandbox: 'read-only', approval: 'never' }, undefined), ['sandbox read-only', 'approval never']);
  });

  it('names a part the host does not list, and only that one', () => {
    assert.deepEqual(unpassedRestriction({ sandbox: 'read-only', approval: 'untrusted' }, CODEX_LIKE), ['approval untrusted']);
    assert.deepEqual(unpassedRestriction({ sandbox: 'none' }, { sandboxes: ['read-only'], approvals: [] }), ['sandbox none']);
  });

  it('names a set network to a launcher that does not pin it, on or off alike, and nothing to one that does', () => {
    assert.deepEqual(unpassedRestriction({ sandbox: 'workspace-write', network: false }, CODEX_LIKE), ['network off']);
    assert.deepEqual(unpassedRestriction({ network: true }, undefined), ['network on']);
    assert.deepEqual(unpassedRestriction({ sandbox: 'workspace-write', network: true }, { ...CODEX_LIKE, network: true }), []);
  });
});

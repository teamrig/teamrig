import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { settingRows } from '../config/settings.ts';
import type { ServiceRoleConfig } from '../config/types.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { OwnerActChange } from './claims.ts';
import { bySignedTime, ownerGateFindings, rolledBackTargets, targetsOf, type DatedChange } from './gate-check.ts';

const SCHEMA: JsonRecord = {
  type: 'object',
  properties: {
    budget: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', default: false },
        overAction: { type: 'string', enum: ['warn', 'ask-lead', 'ask', 'block'], default: 'warn' },
        quietHours: {
          type: 'object',
          properties: {
            startUtc: { type: 'string' },
            endUtc: { type: 'string' },
            action: { type: 'string', enum: ['warn', 'ask-lead', 'ask', 'block'] },
          },
        },
      },
    },
    secretGuard: { type: 'object', properties: { redact: { type: 'boolean', default: true } } },
    owner: {
      type: 'object',
      properties: {
        proof: {
          type: 'object',
          properties: { adapter: { type: 'string', enum: ['none', 'windows-hello', 'touch-id'], default: 'none' }, ttlSeconds: { type: 'integer', default: 300 } },
        },
      },
    },
    messages: { type: 'object', properties: { maxLines: { type: 'integer', default: 10 } } },
  },
};

const set = (path: string, text: string | undefined): OwnerActChange => ({ kind: 'settings', sets: [{ path, text }] });

const dated = (minute: number, change: OwnerActChange): DatedChange => ({ issuedAt: `2026-12-24T05:${String(minute).padStart(2, '0')}:00.000Z`, change });

function findings(raw: JsonRecord, changes: readonly OwnerActChange[], roles: Readonly<Record<string, ServiceRoleConfig>> = {}): readonly string[] {
  return ownerGateFindings({ changes, rows: settingRows(SCHEMA, raw, []), roles, connectors: {} }).map((finding) => finding.target);
}

const REMOVE_JIRA: OwnerActChange = { kind: 'connector-remove', id: 'jira' };

describe('ownerGateFindings', () => {
  it('finds nothing in a config at its defaults with no act', () => {
    assert.deepEqual(findings({}, []), []);
  });

  it('finds an owner-settable key set by hand, never a key a session may set', () => {
    assert.deepEqual(findings({ budget: { overAction: 'block' }, messages: { maxLines: 20 } }, []), ['budget.overAction']);
  });

  it('holds a key the newest signed act set, typed against its row', () => {
    assert.deepEqual(findings({ budget: { enabled: true, overAction: 'block' } }, [set('budget.overAction', 'block'), set('budget.enabled', 'true')]), []);
  });

  it('takes the newest act of a key, so an older signed value no longer holds it', () => {
    assert.deepEqual(findings({ budget: { overAction: 'block' } }, [set('budget.overAction', 'block'), set('budget.overAction', 'ask')]), ['budget.overAction']);
  });

  it('finds a signed value put back to its default by hand', () => {
    assert.deepEqual(findings({ secretGuard: { redact: true } }, [set('secretGuard.redact', 'false')]), ['secretGuard.redact']);
  });

  it('holds a signed unset, and finds the key once set again by hand', () => {
    const unset = [set('budget.quietHours.startUtc', '22:00'), set('budget.quietHours.startUtc', undefined)];
    assert.deepEqual(findings({}, unset), []);
    assert.deepEqual(findings({ budget: { quietHours: { startUtc: '23:00' } } }, unset), ['budget.quietHours.startUtc']);
  });

  it('takes a signed text that no longer reads for its row as no claim', () => {
    assert.deepEqual(findings({ budget: { overAction: 'block' } }, [set('budget.overAction', 'stop')]), ['budget.overAction']);
  });

  it('leaves the adapter that enrolment wrote to the proof state, and still finds the other proof keys', () => {
    assert.deepEqual(findings({ owner: { proof: { adapter: 'windows-hello' } } }, []), []);
    assert.deepEqual(findings({ owner: { proof: { adapter: 'windows-hello', ttlSeconds: 900 } } }, []), ['owner.proof.ttlSeconds']);
  });

  it('finds an adapter that is not the one a signed act set', () => {
    assert.deepEqual(findings({ owner: { proof: { adapter: 'touch-id' } } }, [set('owner.proof.adapter', 'windows-hello')]), ['owner.proof.adapter']);
  });

  it('checks no key when the schema could not be read, roles still', () => {
    const roles = { ship: { holders: ['s-1'], commands: ['queue ship'] } } satisfies Record<string, ServiceRoleConfig>;
    const result = ownerGateFindings({ changes: [], rows: undefined, roles, connectors: {} }).map((finding) => finding.target);
    assert.deepEqual(result, ['serviceRoles.ship.holders.s-1', 'serviceRoles.ship.commands.queue ship']);
  });

  it('holds holders and commands the grants signed, and finds those added by hand', () => {
    const grants: OwnerActChange[] = [
      { kind: 'grant', role: 'ship', holder: 's-1', commands: ['queue ship'] },
      { kind: 'grant', role: 'ship', holder: 's-2', commands: [] },
    ];
    assert.deepEqual(findings({}, grants, { ship: { holders: ['s-1', 's-2'], commands: ['queue ship'] } }), []);
    assert.deepEqual(findings({}, grants, { ship: { holders: ['s-1', 's-3'], commands: ['queue ship', 'queue merge'] } }), [
      'serviceRoles.ship.holders.s-3',
      'serviceRoles.ship.commands.queue merge',
    ]);
  });

  it('finds nothing for a holder or command taken off by hand: less permission', () => {
    const grants: OwnerActChange[] = [{ kind: 'grant', role: 'ship', holder: 's-1', commands: ['queue ship', 'queue merge'] }];
    assert.deepEqual(findings({}, grants, { ship: { holders: ['s-1'], commands: ['queue ship'] } }), []);
    assert.deepEqual(findings({}, grants, {}), []);
  });

  it('replaces the named holders with the team on a grant to the team', () => {
    const grants: OwnerActChange[] = [
      { kind: 'grant', role: 'close', holder: 's-1', commands: ['issue close'] },
      { kind: 'grant', role: 'close', holder: 'team', commands: [] },
    ];
    assert.deepEqual(findings({}, grants, { close: { holders: 'team', commands: ['issue close'] } }), []);
    assert.deepEqual(findings({}, grants, { close: { holders: ['s-1'], commands: ['issue close'] } }), ['serviceRoles.close.holders.s-1']);
  });

  it('finds a holder whose grant a later revoke took back, and a role revoked whole and put back by hand', () => {
    const role = { ship: { holders: ['s-1'], commands: ['queue ship'] } } satisfies Record<string, ServiceRoleConfig>;
    const grant: OwnerActChange = { kind: 'grant', role: 'ship', holder: 's-1', commands: ['queue ship'] };
    assert.deepEqual(findings({}, [grant, { kind: 'revoke', role: 'ship', holder: 's-1' }], role), ['serviceRoles.ship.holders.s-1', 'serviceRoles.ship.commands.queue ship']);
    assert.deepEqual(findings({}, [grant, { kind: 'revoke', role: 'ship', holder: undefined }], role), ['serviceRoles.ship.holders.s-1', 'serviceRoles.ship.commands.queue ship']);
  });

  it('keeps the other holders when one is revoked', () => {
    const changes: OwnerActChange[] = [
      { kind: 'grant', role: 'ship', holder: 's-1', commands: ['queue ship'] },
      { kind: 'grant', role: 'ship', holder: 's-2', commands: [] },
      { kind: 'revoke', role: 'ship', holder: 's-1' },
    ];
    assert.deepEqual(findings({}, changes, { ship: { holders: ['s-2'], commands: ['queue ship'] } }), []);
  });

  it('says what is wrong in words', () => {
    const [finding] = ownerGateFindings({ changes: [set('budget.overAction', 'ask')], rows: settingRows(SCHEMA, { budget: { overAction: 'block' } }, []), roles: {}, connectors: {} });
    assert.equal(finding?.text, `budget.overAction is "block", but the owner's key last signed "ask"`);
  });

  it('finds a connector section put back by hand after its signed removal, and no other section', () => {
    const connectors = { jira: { site: 'acme' }, slack: {} };
    assert.deepEqual(ownerGateFindings({ changes: [REMOVE_JIRA], rows: undefined, roles: {}, connectors }), [
      { target: 'connectors.jira', text: "connectors.jira is in the config, but the owner's key last signed its removal" },
    ]);
  });

  it('finds nothing for a removed section that stays out, or for a section no act removed', () => {
    assert.deepEqual(ownerGateFindings({ changes: [REMOVE_JIRA], rows: undefined, roles: {}, connectors: { slack: {} } }), []);
    assert.deepEqual(ownerGateFindings({ changes: [], rows: undefined, roles: {}, connectors: { jira: {} } }), []);
  });
});

describe('bySignedTime', () => {
  it('orders the changes by when each was signed, whatever order the log holds them in', () => {
    const older = set('budget.overAction', 'block');
    const newer = set('budget.overAction', 'ask');
    assert.deepEqual(bySignedTime([dated(2, newer), dated(1, older)]), [older, newer]);
  });
});

describe('targetsOf', () => {
  it('names the whole section of a connector remove', () => {
    assert.deepEqual(targetsOf(REMOVE_JIRA), ['connectors.jira']);
  });

  it('names each key a settings act sets, and the whole role of a grant or a revoke', () => {
    const settings: OwnerActChange = { kind: 'settings', sets: [{ path: 'budget.enabled', text: 'true' }, { path: 'budget.overAction', text: 'ask' }] };
    assert.deepEqual(targetsOf(settings), ['budget.enabled', 'budget.overAction']);
    assert.deepEqual(targetsOf({ kind: 'grant', role: 'ship', holder: 's-1', commands: [] }), ['serviceRoles.ship']);
    assert.deepEqual(targetsOf({ kind: 'revoke', role: 'ship', holder: undefined }), ['serviceRoles.ship']);
  });
});

describe('rolledBackTargets', () => {
  const grant: OwnerActChange = { kind: 'grant', role: 'ship', holder: 's-1', commands: ['queue ship'] };
  const revoke: OwnerActChange = { kind: 'revoke', role: 'ship', holder: 's-1' };

  const targets = (verified: readonly DatedChange[], missing: readonly DatedChange[]): readonly string[] => [...rolledBackTargets(verified, missing)];

  it('gives nothing when no act is missing', () => {
    assert.deepEqual(targets([dated(1, grant), dated(2, revoke)], []), []);
  });

  it('gives the role whose revoke is missing', () => {
    assert.deepEqual(targets([dated(1, grant)], [dated(2, revoke)]), ['serviceRoles.ship']);
  });

  it('gives the key whose newest set, or whose unset, is missing', () => {
    assert.deepEqual(targets([dated(1, set('budget.overAction', 'block'))], [dated(2, set('budget.overAction', 'ask'))]), ['budget.overAction']);
    assert.deepEqual(targets([], [dated(1, set('budget.overAction', undefined))]), ['budget.overAction']);
  });

  it('weighs the missing acts together, so two of one revoke do not hide each other', () => {
    assert.deepEqual(targets([dated(1, grant)], [dated(2, revoke), dated(3, revoke)]), ['serviceRoles.ship']);
  });

  it('gives nothing once the owner signed past the missing act', () => {
    assert.deepEqual(targets([dated(1, grant), dated(3, revoke)], [dated(2, revoke)]), []);
    assert.deepEqual(targets([dated(3, set('budget.overAction', 'block'))], [dated(2, set('budget.overAction', 'ask'))]), []);
  });

  it('gives the connector whose removal is missing, until the owner signs it again', () => {
    assert.deepEqual(targets([], [dated(1, REMOVE_JIRA)]), ['connectors.jira']);
    assert.deepEqual(targets([dated(2, REMOVE_JIRA)], [dated(1, REMOVE_JIRA)]), []);
  });

  it('gives a role whose holders are the same and whose commands differ', () => {
    const more: OwnerActChange = { kind: 'grant', role: 'ship', holder: 's-1', commands: ['queue merge'] };
    assert.deepEqual(targets([dated(1, grant)], [dated(2, more)]), ['serviceRoles.ship']);
  });
});

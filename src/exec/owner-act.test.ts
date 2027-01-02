import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execRequest } from '../testing/exec-request.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { AuditLog, type AuditEvent, type AuditState } from './audit.ts';
import { execApprovalAct } from './owner-act.ts';
import { requestSha256, type ExecRequest } from './request.ts';
import { pinSha256, type RuntimePin } from './runtime-pin.ts';

const PATH = 'C:/team/exec/audit.jsonl';
const START = '2030-01-07T10:00:00.000Z';
const TEAM = 'team-a';
const PIN: RuntimePin = { id: 'P1', path: '/usr/local/bin/node', sha256: 'a'.repeat(64), version: 'v22.11.0', requester: 'alpha', createdAt: START };

/** The state of a log that holds each of `events`, appended in order. */
async function stateHolding(events: readonly AuditEvent[]): Promise<AuditState> {
  const clock = new FakeClock(START);
  const log = new AuditLog(PATH, new MemoryFiles({}, clock), new InlineMutex(), clock);
  for (const event of events) {
    const appended = await log.append(() => event);
    assert.ok(appended.ok, appended.ok ? '' : appended.refusal);
  }
  const read = await log.read();
  assert.ok(read.ok, read.ok ? '' : read.reason);
  return read.state;
}

function holdingRequest(request: ExecRequest): Promise<AuditState> {
  return stateHolding([{ type: 'request', request }]);
}

describe('execApprovalAct (T7388)', () => {
  it("binds a request's id and the SHA-256 of the request the log holds, for the team, with no commit or card", async () => {
    const request = execRequest();
    const act = execApprovalAct(await holdingRequest(request), TEAM, 'R1');
    assert.deepEqual(act, { team: TEAM, act: ['exec', 'approve', 'R1', requestSha256(request)], commit: null, cardDigest: null });
  });

  it("binds a runtime pin's id and the SHA-256 of the pin the log holds", async () => {
    const act = execApprovalAct(await stateHolding([{ type: 'pin-request', pin: PIN }]), TEAM, 'P1');
    assert.deepEqual(act, { team: TEAM, act: ['exec', 'approve', 'P1', pinSha256(PIN)], commit: null, cardDigest: null });
  });

  it('binds nothing for an id the log does not hold', async () => {
    const state = await stateHolding([{ type: 'request', request: execRequest() }, { type: 'pin-request', pin: PIN }]);
    assert.equal(execApprovalAct(state, TEAM, 'R2'), undefined);
    assert.equal(execApprovalAct(state, TEAM, 'P2'), undefined);
  });

  it('binds another act for a request that differs, so a proof for one approves no other', async () => {
    const first = execApprovalAct(await holdingRequest(execRequest()), TEAM, 'R1');
    const changed = execApprovalAct(await holdingRequest(execRequest({ ownerGated: true })), TEAM, 'R1');
    assert.ok(first !== undefined && changed !== undefined);
    assert.notDeepEqual(first.act, changed.act);
  });
});

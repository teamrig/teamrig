import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execRequest } from '../testing/exec-request.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { OWNER_PROOF_RECORD } from '../testing/owner-proof-record.ts';
import { MS_PER_HOUR, MS_PER_MINUTE } from '../core/time.ts';
import { AuditLog, type AuditAppend, type AuditEvent, type AuditState, type Review, type RunOutcome } from './audit.ts';
import { sha256Hex } from './digest.ts';
import { requestSha256, type ExecRequest } from './request.ts';
import { pinSha256, type RuntimePin } from './runtime-pin.ts';
import {
  approvalExpiry,
  awaitingReview,
  nextReviewClose,
  decidePinReview,
  decideReview,
  pinReviewPayload,
  pinSignatureValid,
  RANDOM_NONCES,
  reviewPayload,
  signatureValid,
  UnsignedReviews,
  type NonceSource,
  type ReviewAsk,
  type ReviewKit,
  type ReviewSigner,
  type ReviewVerifier,
  type Signed,
} from './review.ts';

const PATH = 'C:/team/exec/audit.jsonl';
const START = '2030-01-07T10:00:00.000Z';
const NOW = Date.parse(START);
const KIT: Omit<ReviewKit, 'nonces'> = { reviewers: { owner: 'owner', security: 'security' }, signer: new UnsignedReviews() };
const DRY_RUN: RunOutcome = { exitCode: 0, timedOut: false, outputSha256: sha256Hex('dry'), outputFile: 'C:/team/exec/out/R1-dry.log', tail: 'inserted 12' };

/** Nonces numbered in the order they are given, so a test can name the one an approval got. */
class CountingNonces implements NonceSource {
  private count = 0;

  next(): string {
    this.count += 1;
    return `nonce-${this.count}`;
  }
}

/** Signs with a hash of a fixed key and the payload, so a test sees exactly what a signature covers. */
class KeyedSigner implements ReviewSigner, ReviewVerifier {
  readonly scheme = 'test-keyed';

  sign(payload: string): string {
    return sha256Hex(`key:${payload}`);
  }

  verify({ scheme, payload, signature }: Signed): boolean {
    return scheme === this.scheme && signature === this.sign(payload);
  }
}

interface World {
  readonly review: (ask: Partial<ReviewAsk>) => Promise<AuditAppend>;
}

async function mustAppend(log: AuditLog, event: AuditEvent): Promise<void> {
  const result = await log.append(() => event);
  assert.ok(result.ok, result.ok ? '' : result.refusal);
}

/** A log holding `request`, and its dry run unless `dryRun` is false; `review` decides on it as the security reviewer by default. */
async function world(request: ExecRequest = execRequest(), kit: Partial<ReviewKit> = {}, dryRun = true): Promise<World> {
  const clock = new FakeClock(START);
  const log = new AuditLog(PATH, new MemoryFiles({}, clock), new InlineMutex(), clock);
  await mustAppend(log, { type: 'request', request });
  if (dryRun) {
    await mustAppend(log, { type: 'dry-run', id: request.id, outcome: DRY_RUN });
  }
  const full: ReviewKit = { ...KIT, nonces: new CountingNonces(), ...kit };
  const base: ReviewAsk = { id: request.id, decision: 'approved', reviewer: 'security', note: 'script read at the bound commit' };
  return { review: (ask) => log.append((state) => decideReview(state, { ...base, ...ask }, clock.now(), full)) };
}

function reviewOf(result: AuditAppend): Review {
  assert.ok(result.ok, result.ok ? '' : result.refusal);
  const { event } = result.line;
  assert.ok(event.type === 'review', `expected a review, got a ${event.type}`);
  return event.review;
}

function refusalOf(result: AuditAppend): string {
  assert.equal(result.ok, false, 'expected a refusal');
  return result.ok ? '' : result.refusal;
}

function at(offsetMs: number): string {
  return new Date(NOW + offsetMs).toISOString();
}

describe('approvalExpiry (T755)', () => {
  it('gives 30 minutes when the request names no window', () => {
    assert.equal(approvalExpiry(null, NOW), NOW + 30 * MS_PER_MINUTE);
  });

  it("lasts until the window closes, and never more than 4 h", () => {
    assert.equal(approvalExpiry({ runAfter: START, expiresBy: at(10 * MS_PER_MINUTE) }, NOW), NOW + 10 * MS_PER_MINUTE);
    assert.equal(approvalExpiry({ runAfter: START, expiresBy: at(6 * MS_PER_HOUR) }, NOW), NOW + 4 * MS_PER_HOUR);
  });

  it('refuses a window that has closed, or one that opens after an approval given now would expire', () => {
    assert.match(String(approvalExpiry({ runAfter: at(-2 * MS_PER_HOUR), expiresBy: at(-MS_PER_HOUR) }, NOW)), /window closed at/u);
    assert.match(String(approvalExpiry({ runAfter: at(5 * MS_PER_HOUR), expiresBy: at(6 * MS_PER_HOUR) }, NOW)), /approve it nearer the time/u);
  });
});

describe('decideReview (T755)', () => {
  it('binds the request and dry run the log holds, with a 30-minute single-use grant', async () => {
    const request = execRequest();
    const review = reviewOf(await (await world(request)).review({}));
    assert.deepEqual(review, {
      id: 'R1',
      decision: 'approved',
      reviewer: 'security',
      ownerGated: false,
      note: 'script read at the bound commit',
      requestSha256: requestSha256(request),
      dryRunSha256: DRY_RUN.outputSha256,
      expiresAt: '2030-01-07T10:30:00.000Z',
      nonce: 'nonce-1',
      scheme: 'unsigned',
      signature: '',
    });
  });

  it('gives an approval inside a window until the window closes', async () => {
    const request = execRequest({ window: { runAfter: at(MS_PER_HOUR), expiresBy: at(2 * MS_PER_HOUR) } });
    assert.equal(reviewOf(await (await world(request)).review({})).expiresAt, at(2 * MS_PER_HOUR));
  });

  it('refuses a session that is neither the security reviewer nor the owner, the requester too', async () => {
    const { review } = await world();
    assert.match(refusalOf(await review({ reviewer: 'alpha' })), /alpha reviews nothing: the security reviewer \(security\) or the owner \(owner\)/u);
    assert.match(refusalOf(await review({ reviewer: 'beta', decision: 'refused', note: 'no' })), /beta reviews nothing/u);
  });

  it("sends the security reviewer's own request to the owner", async () => {
    const { review } = await world(execRequest({ requester: 'security' }));
    assert.match(refusalOf(await review({ decision: 'escalated', note: 'mine' })), /R1 is security's own request: the owner \(owner\) reviews it/u);
    assert.equal(reviewOf(await review({ reviewer: 'owner' })).reviewer, 'owner');
  });

  it('lets only the owner review when the team has no security reviewer', async () => {
    const { review } = await world(execRequest(), { reviewers: { owner: 'owner', security: undefined } });
    assert.match(refusalOf(await review({})), /no security reviewer is set \(roles\.securityReviewer\), so only the owner \(owner\) reviews R1/u);
    assert.equal(reviewOf(await review({ reviewer: 'owner' })).decision, 'approved');
  });

  it('lets the security reviewer only escalate an owner-gated request, and the owner settle it', async () => {
    const { review } = await world(execRequest({ ownerGated: true }));
    assert.match(refusalOf(await review({})), /R1 is owner-gated: the owner \(owner\) approves or refuses it/u);
    assert.match(refusalOf(await review({ decision: 'refused', note: 'use the route' })), /owner-gated/u);
    const escalation = reviewOf(await review({ decision: 'escalated', note: 'checklist passes; deletes history' }));
    assert.deepEqual([escalation.ownerGated, escalation.expiresAt, escalation.nonce], [true, null, null]);
    const approval = reviewOf(await review({ reviewer: 'owner', note: '' }));
    assert.deepEqual([approval.reviewer, approval.ownerGated, approval.nonce], ['owner', true, 'nonce-1']);
  });

  it('makes an escalated request owner-gated, so the security reviewer can no longer settle it', async () => {
    const { review } = await world();
    assert.equal(reviewOf(await review({ decision: 'escalated', note: 'touches user data' })).ownerGated, true);
    assert.match(refusalOf(await review({})), /R1 is owner-gated/u);
    assert.match(refusalOf(await review({ decision: 'escalated', note: 'again' })), /R1 is already escalated to the owner/u);
  });

  it('never lets the owner escalate: the owner is who an escalation goes to', async () => {
    const { review } = await world();
    assert.match(refusalOf(await review({ reviewer: 'owner', decision: 'escalated', note: 'x' })), /the owner settles R1: approve or refuse it/u);
  });

  it('needs a note on a refusal or an escalation, not on an approval', async () => {
    const { review } = await world();
    assert.match(refusalOf(await review({ decision: 'refused', note: '  ' })), /a refusal needs a note: the reason and the safe alternative/u);
    assert.match(refusalOf(await review({ decision: 'escalated', note: '' })), /an escalation needs a note/u);
    const refusal = reviewOf(await review({ decision: 'refused', note: 'run the refill route instead' }));
    assert.deepEqual([refusal.decision, refusal.expiresAt, refusal.nonce], ['refused', null, null]);
  });

  it("leaves the request's life to the log: no approval before the dry run, none after a refusal", async () => {
    const { review } = await world(execRequest(), {}, false);
    assert.match(refusalOf(await review({})), /R1's dry run has not run yet/u);
    reviewOf(await review({ decision: 'refused', note: 'no dry run in time' }));
    assert.match(refusalOf(await review({})), /R1 is already refused/u);
  });

  it('refuses an unknown request, and an approval whose window has closed', async () => {
    assert.match(refusalOf(await (await world()).review({ id: 'R9' })), /no request R9 in the audit log/u);
    const closed = execRequest({ window: { runAfter: at(-2 * MS_PER_HOUR), expiresBy: at(-MS_PER_HOUR) } });
    assert.match(refusalOf(await (await world(closed)).review({})), /R1 cannot be approved now: its window closed at 2030-01-07T09:00:00\.000Z/u);
  });
});

describe('review signatures (T755)', () => {
  it("a signer's signature covers every field of the review but itself", async () => {
    const signer = new KeyedSigner();
    const review = reviewOf(await (await world(execRequest(), { signer })).review({}));
    assert.equal(review.scheme, 'test-keyed');
    assert.ok(signatureValid(review, signer));
    const changes: Partial<Review>[] = [
      { id: 'R2' },
      { decision: 'refused' },
      { reviewer: 'owner' },
      { ownerGated: true },
      { note: 'other' },
      { requestSha256: 'c'.repeat(64) },
      { dryRunSha256: null },
      { expiresAt: '2030-01-07T14:00:00.000Z' },
      { nonce: 'nonce-2' },
      { scheme: 'unsigned' },
    ];
    assert.deepEqual(new Set(changes.flatMap(Object.keys)), new Set(Object.keys(review).filter((key) => key !== 'signature')));
    for (const change of changes) {
      assert.equal(signatureValid({ ...review, ...change }, signer), false, `a change of ${Object.keys(change).join()} kept the signature valid`);
    }
  });

  it('passes an unsigned review only with the unsigned scheme and an empty signature', () => {
    const unsigned = new UnsignedReviews();
    assert.equal(unsigned.sign(), '');
    assert.ok(unsigned.verify({ scheme: 'unsigned', payload: '{}', signature: '' }));
    assert.equal(unsigned.verify({ scheme: 'unsigned', payload: '{}', signature: 'forged' }), false);
    assert.equal(unsigned.verify({ scheme: 'test-keyed', payload: '{}', signature: '' }), false);
  });

  it('gives each approval 128 random bits of hex as its nonce', () => {
    const [first, second] = [RANDOM_NONCES.next(), RANDOM_NONCES.next()];
    assert.match(first, /^[0-9a-f]{32}$/u);
    assert.notEqual(first, second);
  });
});

describe('decidePinReview (#870)', () => {
  const PIN: RuntimePin = { id: 'P1', path: '/usr/local/bin/node', sha256: 'a'.repeat(64), version: 'v22.11.0', requester: 'alpha', createdAt: START };

  /** A log holding `pin`, and a review asked of it under the lock, with KIT's reviewers unless `kit` says otherwise. */
  async function pinWorld(pin: RuntimePin = PIN, kit: Omit<ReviewKit, 'nonces'> = KIT): Promise<{ readonly log: AuditLog; readonly review: (ask: Partial<ReviewAsk>) => Promise<AuditAppend> }> {
    const clock = new FakeClock(START);
    const log = new AuditLog(PATH, new MemoryFiles({}, clock), new InlineMutex(), clock);
    await mustAppend(log, { type: 'pin-request', pin });
    return { log, review: async (ask) => log.append((state) => decidePinReview(state, { id: 'P1', decision: 'approved', reviewer: 'security', note: '', ...ask }, kit)) };
  }

  function refusal(result: AuditAppend): string {
    assert.equal(result.ok, false);
    return result.ok ? '' : result.refusal;
  }

  it("lets the security reviewer approve another session's pin, binding the pin's path, hash and version", async () => {
    const { review } = await pinWorld();
    const result = await review({ note: 'matches SHASUMS256.txt' });
    assert.ok(result.ok);
    const record = result.state.pins.get('P1');
    assert.deepEqual(record?.review, { id: 'P1', decision: 'approved', reviewer: 'security', note: 'matches SHASUMS256.txt', pinSha256: pinSha256(PIN), scheme: 'unsigned', signature: '', at: START });
    assert.equal(result.state.activePin, 'P1');
  });

  it("lets the owner settle any pin, and sends the security reviewer's own pin to the owner", async () => {
    const own = await pinWorld({ ...PIN, requester: 'security' });
    assert.match(refusal(await own.review({})), /P1 is security's own runtime pin: the owner \(owner\) reviews it/u);
    assert.ok((await own.review({ reviewer: 'owner' })).ok);
  });

  it('refuses another session, an escalation, a refusal with no note, and a pin no log holds', async () => {
    const { review } = await pinWorld();
    assert.match(refusal(await review({ reviewer: 'alpha' })), /alpha reviews nothing: the security reviewer \(security\) or the owner \(owner\) reviews P1/u);
    assert.match(refusal(await review({ decision: 'escalated', note: 'big' })), /a runtime pin is not escalated: approve or refuse P1/u);
    assert.match(refusal(await review({ decision: 'escalated', reviewer: 'owner', note: 'big' })), /not escalated/u);
    assert.match(refusal(await review({ decision: 'refused' })), /a refusal needs a note: the reason, and which runtime to pin instead/u);
    assert.match(refusal(await review({ id: 'P2' })), /no runtime pin P2 in the audit log/u);
    const refused = await review({ decision: 'refused', note: 'not the release binary' });
    assert.ok(refused.ok);
    assert.equal(refused.state.activePin, undefined);
  });

  it('leaves the owner alone to review when no security reviewer is set', async () => {
    const { review } = await pinWorld(PIN, { ...KIT, reviewers: { owner: 'owner', security: undefined } });
    assert.match(refusal(await review({})), /no security reviewer is set \(roles\.securityReviewer\), so only the owner \(owner\) reviews P1/u);
    assert.ok((await review({ reviewer: 'owner' })).ok);
  });

  it('signs what the pin review binds, so a field changed after signing makes it invalid', async () => {
    const signer = new KeyedSigner();
    const { review } = await pinWorld(PIN, { ...KIT, signer });
    const result = await review({});
    assert.ok(result.ok);
    const signed = result.state.pins.get('P1')?.review;
    assert.ok(signed !== undefined);
    assert.equal(signed.signature, signer.sign(pinReviewPayload(signed)));
    assert.equal(pinSignatureValid(signed, signer), true);
    assert.equal(pinSignatureValid({ ...signed, pinSha256: 'f'.repeat(64) }, signer), false);
  });

  it("keeps the owner's proof on the owner's approval only, under the signature (T7388)", async () => {
    const signer = new KeyedSigner();
    const { review } = await pinWorld(PIN, { ...KIT, signer });
    assert.match(refusal(await review({ ownerProof: OWNER_PROOF_RECORD })), /only the owner's approval carries an owner proof, not security's approved review of P1/u);
    assert.match(refusal(await review({ reviewer: 'owner', decision: 'refused', note: 'no', ownerProof: OWNER_PROOF_RECORD })), /not owner's refused review of P1/u);
    const result = await review({ reviewer: 'owner', ownerProof: OWNER_PROOF_RECORD });
    assert.ok(result.ok);
    const signed = result.state.pins.get('P1')?.review;
    assert.ok(signed !== undefined);
    assert.deepEqual(signed.ownerProof, OWNER_PROOF_RECORD);
    assert.equal(pinSignatureValid(signed, signer), true);
    assert.equal(pinSignatureValid({ ...signed, ownerProof: { ...OWNER_PROOF_RECORD, signature: 'b3RoZXI=' } }, signer), false);
  });
});

describe('owner proofs on request reviews (T7388)', () => {
  it("keeps the owner's proof on the owner's approval, and the signature covers it", async () => {
    const signer = new KeyedSigner();
    const review = reviewOf(await (await world(execRequest({ ownerGated: true }), { signer })).review({ reviewer: 'owner', ownerProof: OWNER_PROOF_RECORD }));
    assert.deepEqual(review.ownerProof, OWNER_PROOF_RECORD);
    assert.ok(signatureValid(review, signer));
    assert.equal(signatureValid({ ...review, ownerProof: { ...OWNER_PROOF_RECORD, actId: '00000000-0000-4000-8000-000000000002' } }, signer), false);
    const { ownerProof: _dropped, ...stripped } = review;
    assert.equal(signatureValid(stripped, signer), false, 'a proof taken off after signing breaks the signature');
  });

  it('signs a review without a proof over the same payload as before the proof existed', async () => {
    const review = reviewOf(await (await world()).review({}));
    assert.equal('ownerProof' in review, false);
    assert.doesNotMatch(reviewPayload(review), /ownerProof/u);
  });

  it("refuses a proof on any review but the owner's approval: a forged refusal only stops a run", async () => {
    const { review } = await world(execRequest({ ownerGated: true }));
    assert.match(refusalOf(await review({ decision: 'escalated', note: 'deletes history', ownerProof: OWNER_PROOF_RECORD })), /only the owner's approval carries an owner proof, not security's escalated review of R1/u);
    assert.match(refusalOf(await review({ reviewer: 'owner', decision: 'refused', note: 'no', ownerProof: OWNER_PROOF_RECORD })), /not owner's refused review of R1/u);
    const security = await world();
    assert.match(refusalOf(await security.review({ ownerProof: OWNER_PROOF_RECORD })), /not security's approved review of R1/u);
  });
});

describe('awaitingReview (T3143)', () => {
  const PIN: RuntimePin = { id: 'P1', path: '/usr/local/bin/node', sha256: 'a'.repeat(64), version: 'v22.11.0', requester: 'alpha', createdAt: START };

  /** A log over fresh files, and how to append to it as the executor would, settling as `reviewer`. */
  function logOf(): { readonly log: AuditLog; readonly settle: (id: string, decision: ReviewAsk['decision'], reviewer?: string) => Promise<void> } {
    const clock = new FakeClock(START);
    const log = new AuditLog(PATH, new MemoryFiles({}, clock), new InlineMutex(), clock);
    const kit: ReviewKit = { ...KIT, nonces: new CountingNonces() };
    return {
      log,
      settle: async (id, decision, reviewer = 'security') => {
        const result = await log.append((state) => decideReview(state, { id, decision, reviewer, note: 'read it' }, clock.now(), kit));
        assert.ok(result.ok, result.ok ? '' : result.refusal);
      },
    };
  }

  async function stateOf(log: AuditLog): Promise<AuditState> {
    const read = await log.read();
    assert.ok(read.ok);
    return read.state;
  }

  it('lists a request once its dry run is logged, one with no dry run at once, and a pin, until a review settles each', async () => {
    const { log, settle } = logOf();
    await mustAppend(log, { type: 'request', request: execRequest() });
    await mustAppend(log, { type: 'request', request: execRequest({ id: 'R2', kind: 'route', dryRunArgv: null, dryRunProgram: null }) });
    await mustAppend(log, { type: 'pin-request', pin: PIN });
    assert.deepEqual(awaitingReview(await stateOf(log), 'security', NOW), ['R2', 'P1']);
    await mustAppend(log, { type: 'dry-run', id: 'R1', outcome: DRY_RUN });
    assert.deepEqual(awaitingReview(await stateOf(log), 'security', NOW), ['R1', 'R2', 'P1']);
    await settle('R1', 'approved');
    await settle('R2', 'escalated');
    await mustAppend(log, { type: 'pin-review', review: { id: 'P1', decision: 'refused', reviewer: 'security', note: 'no', pinSha256: pinSha256(PIN), scheme: 'unsigned', signature: '' } });
    assert.deepEqual(awaitingReview(await stateOf(log), 'security', NOW), []);
  });

  it("lists no owner-gated request nor the reviewer's own request or pin: those wait on the owner", async () => {
    const { log } = logOf();
    await mustAppend(log, { type: 'request', request: execRequest({ dryRunArgv: null, dryRunProgram: null, kind: 'route', ownerGated: true }) });
    await mustAppend(log, { type: 'request', request: execRequest({ id: 'R2', dryRunArgv: null, dryRunProgram: null, kind: 'route', requester: 'security' }) });
    await mustAppend(log, { type: 'pin-request', pin: { ...PIN, requester: 'security' } });
    assert.deepEqual(awaitingReview(await stateOf(log), 'security', NOW), []);
    assert.deepEqual(awaitingReview(await stateOf(log), 'teamrig/security', NOW), ['R2', 'P1']);
  });

  it('drops a request once its window closes, since no approval of it could be used, and names the first close ahead', async () => {
    const { log } = logOf();
    const late = '2030-01-07T12:00:00.000Z';
    const soon = '2030-01-07T11:00:00.000Z';
    const route = { dryRunArgv: null, dryRunProgram: null, kind: 'route' } as const;
    await mustAppend(log, { type: 'request', request: execRequest({ ...route, window: { runAfter: START, expiresBy: late } }) });
    await mustAppend(log, { type: 'request', request: execRequest({ ...route, id: 'R2', window: { runAfter: START, expiresBy: soon } }) });
    await mustAppend(log, { type: 'request', request: execRequest({ ...route, id: 'R3' }) });
    await mustAppend(log, { type: 'pin-request', pin: PIN });
    const state = await stateOf(log);
    const now = awaitingReview(state, 'security', NOW);
    assert.deepEqual(now, ['R1', 'R2', 'R3', 'P1']);
    assert.equal(nextReviewClose(state, now, NOW), Date.parse(soon));
    const later = awaitingReview(state, 'security', Date.parse(soon));
    assert.deepEqual(later, ['R1', 'R3', 'P1']);
    assert.equal(nextReviewClose(state, later, Date.parse(soon)), Date.parse(late));
    const closed = awaitingReview(state, 'security', Date.parse(late));
    assert.deepEqual(closed, ['R3', 'P1']);
    assert.equal(nextReviewClose(state, closed, Date.parse(late)), undefined);
  });
});

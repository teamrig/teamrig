import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import type { RelayResult, RelaySession } from '../relay/ports.ts';
import { encodeEnvelope, signEnvelope } from '../relay/wire/envelope.ts';
import { homeId, privateKeyFromSeed, rawPublicKey } from '../relay/wire/keys.ts';
import { signLogin } from '../relay/wire/login.ts';
import { FakeClock } from './fake-clock.ts';
import { FakeRelay } from './fake-relay.ts';

const EPOCH = new Uint8Array(8).fill(9);

function home(fill: number) {
  const privateKey = privateKeyFromSeed(new Uint8Array(32).fill(fill));
  const publicKey = rawPublicKey(privateKey);
  return { privateKey, publicKey, id: homeId(publicKey) };
}

type Home = ReturnType<typeof home>;

const a = home(1);
const b = home(2);
const stranger = home(3);

function value<T>(result: RelayResult<T>): T {
  assert.equal(result.kind, 'answered', JSON.stringify(result));
  assert.ok(result.kind === 'answered');
  return result.value;
}

async function tryLogin(relay: FakeRelay, who: Home, change: { origin?: string; signer?: Home; waitMs?: number; clock?: FakeClock } = {}) {
  const { challenge } = value(await relay.challenge());
  change.clock?.advance(change.waitMs ?? 0);
  const statement = { challenge, origin: change.origin ?? relay.origin, publicKey: who.publicKey };
  return { statement, result: await relay.login(statement, signLogin((change.signer ?? who).privateKey, statement)) };
}

async function login(relay: FakeRelay, who: Home): Promise<RelaySession> {
  return value((await tryLogin(relay, who)).result);
}

function mail(from: Home, to: Home, seq: bigint, body: number, v = 1): Uint8Array {
  return encodeEnvelope(signEnvelope(from.privateKey, {
    v, from: from.id, to: to.id, epoch: EPOCH, seq, at: 1n, sealKey: new Uint8Array(16), ephemeral: new Uint8Array(32), sealed: Uint8Array.of(body),
  }));
}

function ackOf(from: Home, seq: bigint, bytes: Uint8Array) {
  return { from: from.id, epoch: EPOCH, seq, sha256: new Uint8Array(createHash('sha256').update(bytes).digest()) };
}

describe('FakeRelay', () => {
  it('logs in a registered home and gives it its own id', async () => {
    const session = await login(new FakeRelay(new FakeClock()).admits(a.publicKey), a);
    assert.deepEqual(session.homeId, a.id);
  });

  it('refuses a login as the contract does', async () => {
    const clock = new FakeClock();
    const relay = new FakeRelay(clock).admits(a.publicKey);
    assert.deepEqual((await tryLogin(relay, a, { origin: 'https://other.example' })).result, { kind: 'refused', code: 'origin' });
    assert.deepEqual((await tryLogin(relay, a, { signer: b })).result, { kind: 'refused', code: 'bad-signature' });
    assert.deepEqual((await tryLogin(relay, stranger)).result, { kind: 'refused', code: 'not-admitted' });
    assert.deepEqual((await tryLogin(relay, a, { clock, waitMs: 60_000 })).result, { kind: 'refused', code: 'challenge' });
  });

  it('takes a challenge once', async () => {
    const relay = new FakeRelay(new FakeClock()).admits(a.publicKey);
    const { statement } = await tryLogin(relay, a);
    assert.deepEqual(await relay.login(statement, signLogin(a.privateKey, statement)), { kind: 'refused', code: 'challenge' });
  });

  it('hands a home its own mail, oldest first, and keeps it until it is acknowledged', async () => {
    const relay = new FakeRelay(new FakeClock()).admits(a.publicKey).admits(b.publicKey);
    const sender = await login(relay, a);
    const receiver = await login(relay, b);
    const first = mail(a, b, 1n, 1);
    const second = mail(a, b, 2n, 2);
    assert.deepEqual(value(await relay.post(sender, first)), { replaced: false });
    await relay.post(sender, second);
    assert.deepEqual(value(await relay.fetch(sender)), { envelopes: [], more: false });
    assert.deepEqual(value(await relay.fetch(receiver, 1)), { envelopes: [first], more: true });
    assert.deepEqual(value(await relay.acknowledge(receiver, [ackOf(a, 1n, first)])), { removed: 1 });
    assert.deepEqual(value(await relay.fetch(receiver)), { envelopes: [second], more: false });
  });

  it('replaces a resent copy in its place, and an acknowledgement of the old copy leaves the new one', async () => {
    const relay = new FakeRelay(new FakeClock()).admits(a.publicKey).admits(b.publicKey);
    const sender = await login(relay, a);
    const receiver = await login(relay, b);
    const old = mail(a, b, 1n, 1);
    const resent = mail(a, b, 1n, 9);
    const second = mail(a, b, 2n, 2);
    await relay.post(sender, old);
    await relay.post(sender, second);
    assert.deepEqual(value(await relay.post(sender, resent)), { replaced: true });
    assert.deepEqual(value(await relay.acknowledge(receiver, [ackOf(a, 1n, old)])), { removed: 0 });
    assert.deepEqual(value(await relay.fetch(receiver)).envelopes, [resent, second]);
  });

  it('refuses a post as the contract does', async () => {
    const relay = new FakeRelay(new FakeClock()).admits(a.publicKey).admits(b.publicKey);
    const sender = await login(relay, a);
    assert.deepEqual(await relay.post(sender, Uint8Array.of(1)), { kind: 'refused', code: 'malformed' });
    assert.deepEqual(await relay.post(sender, mail(a, b, 1n, 1, 2)), { kind: 'refused', code: 'version' });
    assert.deepEqual(await relay.post(sender, mail(b, a, 1n, 1)), { kind: 'refused', code: 'not-sender' });
    assert.deepEqual(await relay.post(sender, mail(a, stranger, 1n, 1)), { kind: 'refused', code: 'no-mailbox' });
  });

  it('refuses an unknown token and one past its hour', async () => {
    const clock = new FakeClock();
    const relay = new FakeRelay(clock).admits(a.publicKey);
    const session = await login(relay, a);
    assert.deepEqual(await relay.fetch({ ...session, token: 'another' }), { kind: 'refused', code: 'token' });
    clock.advance(60 * 60_000);
    assert.deepEqual(await relay.fetch(session), { kind: 'refused', code: 'token' });
  });

  it('fails every call while it is unreachable, and keeps its mail', async () => {
    const relay = new FakeRelay(new FakeClock()).admits(a.publicKey).admits(b.publicKey);
    await relay.post(await login(relay, a), mail(a, b, 1n, 1));
    const receiver = await login(relay, b);
    relay.failsWith('the relay could not be reached');
    assert.deepEqual(await relay.fetch(receiver), { kind: 'failed', reason: 'the relay could not be reached' });
    relay.failsWith(undefined);
    assert.equal(value(await relay.fetch(receiver)).envelopes.length, 1);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { TimeZone } from '../core/zone.ts';
import { chatCredentialDigest } from '../plugin-api/chat.ts';
import { FakeChat } from '../testing/fake-chat.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { credentialSeenPath, testNewCredentials, type CredentialTestDeps } from './new-credential.ts';
import { startChats } from './start.ts';

/** #2473 slice 2: one test notice for a new credential, at most once, and nothing but a digest kept. */
const DIR = '/state/chat';
const FIRST = chatCredentialDigest('first');
const SECOND = chatCredentialDigest('second');

function world(over: Partial<CredentialTestDeps> = {}) {
  const clock = new FakeClock('2026-11-30T22:05:00Z');
  const files = new MemoryFiles({}, clock);
  const phone = new FakeChat();
  const told: string[] = [];
  const deps: CredentialTestDeps = {
    files,
    lock: new InlineMutex(),
    clock,
    dir: DIR,
    team: 'shop',
    connectors: { phone },
    tellLead: (line) => {
      told.push(line);
      return Promise.resolve();
    },
    scanner: new SecretScanner(),
    hostNames: [],
    zone: TimeZone.of('America/New_York') ?? assert.fail(),
    aliases: { shop: 'the-shop' },
    leadName: 'lead',
    ...over,
  };
  return { deps, files, phone, told };
}

describe("a new credential's test notice (#2473 slice 2)", () => {
  it('goes once for the first credential and once for each change, and never for one already kept', async () => {
    const { deps, phone, told } = world();
    assert.deepEqual(await testNewCredentials({ phone: FIRST }, deps), ['phone']);
    assert.deepEqual(await testNewCredentials({ phone: FIRST }, deps), []);
    assert.deepEqual(phone.texts(), ["the-shop · alerts · 17:05 EST\nTest: this chat now gets the team's notices"]);
    assert.deepEqual(await testNewCredentials({ phone: SECOND }, deps), ['phone']);
    assert.equal(phone.sent.length, 2);
    assert.deepEqual(told, []);
  });

  it('keeps the digest before the notice goes, so one with no answer is told to the lead and not sent again', async () => {
    const { deps, files, phone, told } = world();
    let keptAtSend: string | undefined;
    const port = {
      start: phone.start,
      poll: phone.poll,
      send: async () => {
        keptAtSend = await files.read(credentialSeenPath(DIR));
        return { kind: 'unknown' as const, reason: 'timed out' };
      },
    };
    await testNewCredentials({ phone: FIRST }, { ...deps, connectors: { phone: port } });
    assert.ok(keptAtSend?.includes(FIRST));
    assert.deepEqual(told, ['chat connector phone has a new credential, but its test notice is not known to have arrived (unknown: timed out); it is not sent again']);
    assert.deepEqual(await testNewCredentials({ phone: FIRST }, deps), []);
    assert.deepEqual(phone.attempts, []);
  });

  it('tells the lead of a wait, and of a connector that throws, without throwing itself', async () => {
    const { deps, phone, told } = world();
    phone.answersNext({ kind: 'retry-after', seconds: 5 });
    await testNewCredentials({ phone: FIRST }, deps);
    const broken = { start: phone.start, poll: phone.poll, send: () => Promise.reject(new Error('bug')) };
    await testNewCredentials({ phone: SECOND }, { ...deps, connectors: { phone: broken } });
    assert.equal(told.length, 2);
    assert.match(told[0] ?? '', /\(the app asked to wait\)/);
    assert.match(told[1] ?? '', /\(failed: bug\)/);
  });

  it('sends nothing whose first line holds a private shape', async () => {
    const { deps, phone, told } = world({ hostNames: ['build-box'], aliases: { shop: 'build-box' } });
    await testNewCredentials({ phone: FIRST }, deps);
    assert.deepEqual(phone.attempts, []);
    assert.match(told[0] ?? '', /held before sending/);
  });

  it("keeps the other connectors' digests, and reads a broken file as none", async () => {
    const { deps, files, phone } = world();
    await testNewCredentials({ phone: FIRST }, deps);
    await testNewCredentials({ other: SECOND }, { ...deps, connectors: { other: new FakeChat() } });
    assert.deepEqual(await testNewCredentials({ phone: FIRST, other: SECOND }, deps), []);
    for (const text of ['not json', '[]', '{"phone":7}']) {
      await files.write(credentialSeenPath(DIR), text);
      assert.deepEqual(await testNewCredentials({ phone: FIRST }, deps), ['phone'], text);
    }
    assert.equal(phone.sent.length, 4);
  });

  it('writes nothing for a connector that gives no digest, or hands its raw credential in place of one', async () => {
    const { deps, files } = world();
    const started = await startChats({
      none: new FakeChat(),
      raw: new FakeChat().startsWith({ kind: 'ready', credential: 'the-raw-credential' }),
      hex: new FakeChat().startsWith({ kind: 'ready', credential: 'a1'.repeat(32) }),
      good: new FakeChat().startsWith({ kind: 'ready', credential: FIRST }),
    });
    assert.deepEqual(Object.keys(started.ready), ['none', 'raw', 'hex', 'good'], 'each may send');
    assert.deepEqual(started.credentials, { good: FIRST });
    assert.deepEqual(await testNewCredentials({}, deps), []);
    assert.equal(await files.read(credentialSeenPath(DIR)), undefined);
  });
});

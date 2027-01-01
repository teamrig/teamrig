import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import type { Sleep } from '../../core/lock.ts';
import { parseVersion } from '../../core/release-version.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { proofOf } from '../../serve/credentials.ts';
import { OPEN_CODE_KEY, OPEN_PATH, PROOF_NONCE_KEY, PROOF_PATH } from '../../serve/gate.ts';
import { HOOK_ANSWER_MAC_HEADER, HOOK_MAC_HEADER, HOOK_NONCE_HEADER, HOOK_PATH, hookRequestMac, isHookAnswerMac } from '../../serve/hook-signing.ts';
import type { ServeReply, ServeRequest } from '../../serve/listener.ts';
import { parseServeRecord, serveRecordText, type ServeRecord } from '../../serve/record.ts';
import { CLI_PID, CliHarness, KIT, type CliResult } from '../../testing/cli-harness.ts';
import { FakeFolderPrivacy } from '../../testing/fake-folder-privacy.ts';
import { FAKE_FREE_PORT, FakeServe } from '../../testing/fake-serve.ts';
import { fakeBodyReader } from '../../testing/serve-request.ts';
import { seedKitHome } from '../../testing/kit-home.ts';
import { EXIT } from '../runtime.ts';
import { hookEnvAllows, hookEnvListOf } from '../../serve/hook-env.ts';
import { hookKeyFileText, parseHookKeyFile } from '../../serve/hook-key-file.ts';
import { textKeyFileText } from '../../serve/text-key.ts';

const RECORD_PATH = join(KIT, 'serve.json');
const HOOK_KEY_PATH = join(KIT, 'serve-hook.key');
const TEXT_KEY_PATH = join(KIT, 'serve-text.key');
const RECORDED_PID = 5150;
const RECORDED_PORT = 4200;
const RECORDED: ServeRecord = { port: RECORDED_PORT, pid: RECORDED_PID, token: 'held-token', version: '0.1.0' };

/** One wait of the service: what it does to the world, by the wait's number from 0. */
type Step = (serve: FakeServe) => Promise<void> | void;

/** A world the service runs in: its fake machine, its signals, and a sleep that runs `steps` then sends SIGINT. */
function world(steps: readonly Step[] = []): { readonly serve: FakeServe; readonly signals: EventEmitter; readonly sleep: Sleep } {
  const serve = new FakeServe();
  const signals = new EventEmitter();
  let waited = 0;
  const sleep: Sleep = async () => {
    const step = steps[waited];
    waited += 1;
    if (step === undefined) {
      signals.emit('SIGINT');
      return;
    }
    await step(serve);
  };
  return { serve, signals, sleep };
}

/** A request to the listening service, from this machine at its own port, as a browser's address bar sends it. */
async function ask(serve: FakeServe, path: string, query: Record<string, string> = {}): Promise<ServeReply> {
  const handler = serve.handler;
  assert.ok(handler !== undefined, 'the service listens');
  const request: ServeRequest = { method: 'GET', path, query: new URLSearchParams(query), headers: new Map([['host', `127.0.0.1:${serve.port}`]]), readBody: fakeBodyReader() };
  return handler(request);
}

function statusOf(reply: ServeReply): number {
  assert.equal(reply.kind, 'answer');
  return reply.kind === 'answer' ? reply.status : 0;
}

function bodyOf(reply: ServeReply): string {
  assert.ok(reply.kind === 'answer' && typeof reply.body === 'string');
  return reply.body;
}

function recordOf(serve: FakeServe): ServeRecord | undefined {
  const text = serve.records.get(RECORD_PATH);
  return text === undefined ? undefined : parseServeRecord(text);
}

/** Every line the run printed, so a spec shows no secret reached either stream. */
function printed(result: CliResult): string {
  return [...result.stdout, ...result.stderr].join('\n');
}

describe('teamrig serve', () => {
  describe('a fresh start', () => {
    it('listens on a free port, records itself user-only, proves its token, and at Ctrl-C closes and removes its record', async () => {
      const kit = new CliHarness();
      let held: ServeRecord | undefined;
      let proof = '';
      const { serve, signals, sleep } = world([
        async (machine) => {
          held = recordOf(machine);
          proof = bodyOf(await ask(machine, PROOF_PATH, { [PROOF_NONCE_KEY]: 'nonce-1' }));
        },
      ]);
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(result.stdout, [`teamrig serve runs at http://127.0.0.1:${FAKE_FREE_PORT}/; Ctrl-C ends it`]);
      assert.deepEqual(held, { port: FAKE_FREE_PORT, pid: CLI_PID, token: 'minted-1', version: KIT_VERSION });
      assert.deepEqual(serve.privateWrites, [TEXT_KEY_PATH, HOOK_KEY_PATH, RECORD_PATH], 'both keys go down before the record names this start');
      assert.equal(proof, proofOf('minted-1', 'nonce-1'));
      assert.equal(serve.handler, undefined, 'the socket is closed at the end');
      assert.equal(serve.records.has(RECORD_PATH), false, 'its own record is removed');
      assert.equal(serve.records.has(HOOK_KEY_PATH), false, 'its own hook key is removed');
      assert.doesNotMatch(printed(result), /minted-/u, 'neither the token nor the hook key is ever printed');
    });

    it('writes a hook key of its own apart from the token, with its route\'s variable allowlist, user-only beside the record (T7567, M1; T7731, C1)', async () => {
      const kit = new CliHarness();
      let key: string | undefined;
      const { serve, signals, sleep } = world([
        (machine) => {
          key = machine.records.get(HOOK_KEY_PATH);
        },
      ]);
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      const file = parseHookKeyFile(key ?? '');
      assert.ok(file !== undefined, 'the file holds the key and the list');
      assert.equal(file.key, 'minted-2');
      assert.notEqual(file.key, 'minted-1', 'never the token');
      const allows = hookEnvAllows(file.env);
      assert.deepEqual(['TEAMRIG_TEAM', 'PATH', 'GH_TOKEN', 'NODE_OPTIONS'].map(allows), [true, true, false, false]);
    });

    it('writes a text key apart from the token and the hook key, and leaves it at its end (T8426)', async () => {
      const kit = new CliHarness();
      const { serve, signals, sleep } = world();
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.equal(serve.records.get(TEXT_KEY_PATH), textKeyFileText('minted-3'));
    });

    it('keeps the text key a former start wrote, so the values made with it outlive a restart (T8426)', async () => {
      const kit = new CliHarness();
      const held = textKeyFileText('k'.repeat(43));
      const { serve, signals, sleep } = world();
      serve.records.set(TEXT_KEY_PATH, held);
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(serve.privateWrites, [HOOK_KEY_PATH, RECORD_PATH], 'the text key is not written again');
      assert.equal(serve.records.get(TEXT_KEY_PATH), held);
    });

    it('leaves a hook key another start wrote over its own', async () => {
      const kit = new CliHarness();
      const other = hookKeyFileText({ key: 'another-start-key', env: hookEnvListOf([], 'linux') });
      const { serve, signals, sleep } = world([
        (machine) => {
          machine.records.set(HOOK_KEY_PATH, other);
        },
      ]);
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.equal(serve.records.get(HOOK_KEY_PATH), other);
    });

    it('runs a hook call signed with its hook key on its hook threads, the variables cut to the allowlist, and closes them at its end', async () => {
      const kit = new CliHarness();
      // The shell guards' set line: sandbox-writer runs only as a member, never as a hook alone (T7567).
      const call = { argv: ['hook', 'guards', 'push-guard', 'readonly-allow', 'sandbox-writer', '--host', 'claude-code'], stdin: '{}', cwd: '/work/app', env: { PATH: '/usr/bin', NOT_A_HOOK_VARIABLE: 'kept out' }, callerPid: 4100, parentPid: 4000 };
      const body = JSON.stringify(call);
      let status = 0;
      let signedAnswer = false;
      const { serve, signals, sleep } = world([
        async (machine) => {
          const handler = machine.handler;
          assert.ok(handler !== undefined, 'the service listens');
          const nonce = 'hook-nonce-0123456789';
          const headers = new Map([
            ['host', `127.0.0.1:${machine.port}`],
            [HOOK_NONCE_HEADER, nonce],
            [HOOK_MAC_HEADER, hookRequestMac('minted-2', nonce, body)],
          ]);
          const reply = await handler({ method: 'POST', path: HOOK_PATH, query: new URLSearchParams(), headers, readBody: fakeBodyReader(body) });
          status = statusOf(reply);
          const mac = reply.kind === 'answer' ? reply.headers[HOOK_ANSWER_MAC_HEADER] : undefined;
          signedAnswer = mac !== undefined && isHookAnswerMac('minted-2', nonce, bodyOf(reply), mac);
        },
      ]);
      serve.hookOutcome = { kind: 'ran', stdout: '{"decision":"allow"}\n', stderr: '', exitCode: 0 };
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual([status, signedAnswer], [200, true]);
      assert.deepEqual(serve.hookCalls, [{ ...call, env: { PATH: '/usr/bin' } }]);
      assert.equal(serve.hookPoolScripts.length, 1);
      assert.equal(serve.hookPoolsClosed, 1, 'its hook threads stop at its end');
    });

    it('listens on the port --port names', async () => {
      const kit = new CliHarness();
      const { serve, signals, sleep } = world();
      const result = await kit.run(['serve', '--port', '4321'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(result.stdout, ['teamrig serve runs at http://127.0.0.1:4321/; Ctrl-C ends it']);
    });

    it('is refused on a taken port and records nothing', async () => {
      const kit = new CliHarness();
      const { serve, signals, sleep } = world();
      serve.takenPorts.add(4321);
      const result = await kit.run(['serve', '--port', '4321'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.refused);
      assert.match(result.stderr.join('\n'), /^REFUSED 127\.0\.0\.1:4321 could not be listened on .*name a free one with --port, or leave it out for any$/u);
      assert.deepEqual(serve.privateWrites, []);
      assert.equal(serve.hookPoolsClosed, serve.hookPoolScripts.length, 'a refused start leaves no hook thread running');
    });

    it('judges the kit home before it listens, and starts in one that is the user\'s alone', async () => {
      const kit = new CliHarness();
      const privacy = new FakeFolderPrivacy();
      const { serve, signals, sleep } = world();
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep, folderPrivacy: privacy });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(privacy.judged, [KIT]);
    });

    it('is refused in a kit home others can read (T7185, F2): no listener, no record, and the fix to run', async () => {
      const kit = new CliHarness();
      const privacy = new FakeFolderPrivacy();
      privacy.verdicts.set(KIT, { kind: 'open', path: KIT, who: ['BUILTIN\\Users'], fix: ['fix-step-1', 'fix-step-2'] });
      const { serve, signals, sleep } = world();
      const result = await kit.run(['serve', '--open'], { serve: serve.ports, signals, sleep, folderPrivacy: privacy });
      assert.equal(result.code, EXIT.refused);
      assert.deepEqual(result.stderr, [
        `REFUSED ${KIT} can be read by more than your account (BUILTIN\\Users), and serve records its token there; run: fix-step-1 && fix-step-2`,
      ]);
      assert.deepEqual(result.stdout, []);
      assert.equal(serve.handler, undefined, 'it never listens');
      assert.deepEqual(serve.privateWrites, []);
    });

    it('is refused when it cannot tell who can read the kit home, so an unread access list is never taken as private', async () => {
      const kit = new CliHarness();
      const privacy = new FakeFolderPrivacy();
      privacy.verdicts.set(KIT, { kind: 'unknown', path: KIT, why: 'its access list could not be read (denied)' });
      const { serve, signals, sleep } = world();
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep, folderPrivacy: privacy });
      assert.equal(result.code, EXIT.refused);
      assert.deepEqual(result.stderr, [
        `REFUSED teamrig could not tell who can read ${KIT}: its access list could not be read (denied), and serve records its token there only once it can tell the folder is yours alone`,
      ]);
      assert.equal(serve.handler, undefined, 'it never listens');
      assert.deepEqual(serve.privateWrites, []);
    });

    for (const typed of ['0', '65536', 'eighty', '-1', '80.5']) {
      it(`refuses --port ${typed} before it listens`, async () => {
        const kit = new CliHarness();
        const { serve, signals, sleep } = world();
        const result = await kit.run(['serve', '--port', typed], { serve: serve.ports, signals, sleep });
        assert.equal(result.code, EXIT.usage);
        assert.match(result.stderr.join('\n'), /--port takes a whole number from 1 to 65535/u);
        assert.equal(serve.privateWrites.length, 0);
      });
    }

    it('leaves a record another start wrote over its own', async () => {
      const kit = new CliHarness();
      const other = serveRecordText({ ...RECORDED, token: 'another-start' });
      const { serve, signals, sleep } = world([
        (machine) => {
          machine.records.set(RECORD_PATH, other);
        },
      ]);
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.equal(serve.records.get(RECORD_PATH), other);
    });

    it('with --open hands the browser a one-time code, never the token, which /open swaps once for a cookie', async () => {
      const kit = new CliHarness();
      const swaps: number[] = [];
      const { serve, signals, sleep } = world([
        async (machine) => {
          const url = new URL(machine.opened[0] ?? '');
          const code = url.searchParams.get(OPEN_CODE_KEY) ?? '';
          swaps.push(statusOf(await ask(machine, OPEN_PATH, { [OPEN_CODE_KEY]: code })));
          swaps.push(statusOf(await ask(machine, OPEN_PATH, { [OPEN_CODE_KEY]: code })));
        },
      ]);
      const result = await kit.run(['serve', '--open'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(serve.opened, [`http://127.0.0.1:${FAKE_FREE_PORT}${OPEN_PATH}?${OPEN_CODE_KEY}=minted-4`], 'minted after the token, the hook key and the text key');
      assert.deepEqual(swaps, [303, 401], 'the code opens once, and a replay is refused');
      assert.doesNotMatch(printed(result), /minted-/u);
    });

    it('with --open and no browser on the system says so, prints no code, and still serves', async () => {
      const kit = new CliHarness();
      const { serve, signals, sleep } = world();
      serve.browserOpens = false;
      const result = await kit.run(['serve', '--open'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok);
      assert.deepEqual(result.stderr, ['FAILED no browser opened on this system; run teamrig serve --open where a browser can open']);
      assert.doesNotMatch(printed(result), /minted-/u);
    });

    describe('once a newer teamrig is current', () => {
      const own = parseVersion(KIT_VERSION);
      assert.ok(own !== undefined, KIT_VERSION);
      const NEWER = `${own.major}.${own.minor + 1}.0`;

      it('ends with exit 0 and an ENDED line, removing its record', async () => {
        const kit = new CliHarness();
        await seedKitHome(kit.files, KIT, KIT_VERSION);
        const { serve, signals, sleep } = world([() => seedKitHome(kit.files, KIT, NEWER), () => assert.fail('no wait after the newer version')]);
        const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
        assert.equal(result.code, EXIT.ok);
        assert.deepEqual(result.stderr, [`ENDED teamrig ${NEWER} is installed, and this service ran ${KIT_VERSION}; start it again`]);
        assert.equal(serve.records.has(RECORD_PATH), false);
      });

      it('runs on when the version current named at its start is newer than its own', async () => {
        const kit = new CliHarness();
        await seedKitHome(kit.files, KIT, NEWER);
        const { serve, signals, sleep } = world([() => undefined]);
        const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
        assert.equal(result.code, EXIT.ok);
        assert.deepEqual(result.stderr, []);
      });
    });
  });

  describe('a second start (T7185, C4)', () => {
    function recorded(kit: CliHarness, serve: FakeServe, alive: boolean): void {
      serve.records.set(RECORD_PATH, serveRecordText(RECORDED));
      if (alive) {
        kit.sessionProcesses.add({ pid: RECORDED_PID, parentPid: 1, name: 'node', commandLine: '' });
      }
    }

    it('reuses a recorded service that proves it holds the recorded token, and starts none', async () => {
      const kit = new CliHarness();
      const { serve, signals, sleep } = world();
      recorded(kit, serve, true);
      serve.answerProof = (port, nonce) => (port === RECORDED_PORT ? proofOf(RECORDED.token, nonce) : undefined);
      const result = await kit.run(['serve'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(result.stdout, [`teamrig serve runs at http://127.0.0.1:${RECORDED_PORT}/ (pid ${RECORDED_PID}, teamrig 0.1.0)`]);
      assert.equal(serve.port, 0, 'nothing listened');
      assert.equal(serve.records.get(RECORD_PATH), serveRecordText(RECORDED), 'the record is left as it was');
    });

    it('with --open asks the proven service for an open code and opens the browser with it', async () => {
      const kit = new CliHarness();
      const { serve, signals, sleep } = world();
      recorded(kit, serve, true);
      serve.answerProof = (_port, nonce) => proofOf(RECORDED.token, nonce);
      serve.answerOneTimeCode = (port, token) => (port === RECORDED_PORT && token === RECORDED.token ? 'code-9' : undefined);
      const result = await kit.run(['serve', '--open'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.deepEqual(serve.opened, [`http://127.0.0.1:${RECORDED_PORT}${OPEN_PATH}?${OPEN_CODE_KEY}=code-9`]);
      assert.doesNotMatch(printed(result), /held-token|code-9/u);
    });

    it('in a kit home others can read, is refused before it reads the record, opening nothing (T7185, F2)', async () => {
      const kit = new CliHarness();
      const privacy = new FakeFolderPrivacy();
      privacy.verdicts.set(KIT, { kind: 'open', path: KIT, who: ['its group'], fix: ['fix-step'] });
      const { serve, signals, sleep } = world();
      recorded(kit, serve, true);
      serve.answerProof = (_port, nonce) => proofOf(RECORDED.token, nonce);
      serve.answerOneTimeCode = () => 'code-9';
      const result = await kit.run(['serve', '--open'], { serve: serve.ports, signals, sleep, folderPrivacy: privacy });
      assert.equal(result.code, EXIT.refused);
      assert.deepEqual(serve.opened, []);
      assert.deepEqual(result.stdout, []);
    });

    it('with --open fails when the proven service gives no open code, opening nothing', async () => {
      const kit = new CliHarness();
      const { serve, signals, sleep } = world();
      recorded(kit, serve, true);
      serve.answerProof = (_port, nonce) => proofOf(RECORDED.token, nonce);
      const result = await kit.run(['serve', '--open'], { serve: serve.ports, signals, sleep });
      assert.equal(result.code, EXIT.failed);
      assert.deepEqual(serve.opened, []);
    });

    const STALE: readonly { readonly what: string; readonly alive: boolean; readonly answer: (nonce: string) => string | undefined }[] = [
      { what: 'whose port answers without the proof', alive: true, answer: (nonce) => proofOf('a-stranger', nonce) },
      { what: 'whose port answers nothing', alive: true, answer: () => undefined },
      { what: 'whose pid is gone', alive: false, answer: (nonce) => proofOf(RECORDED.token, nonce) },
    ];
    for (const { what, alive, answer } of STALE) {
      it(`starts anew with a new token past a recorded service ${what}, opening no stranger`, async () => {
        const kit = new CliHarness();
        let held: ServeRecord | undefined;
        const { serve, signals, sleep } = world([
          (machine) => {
            held = recordOf(machine);
          },
        ]);
        recorded(kit, serve, alive);
        serve.answerProof = (_port, nonce) => answer(nonce);
        serve.answerOneTimeCode = () => 'stranger-code';
        const result = await kit.run(['serve', '--open'], { serve: serve.ports, signals, sleep });
        assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
        assert.equal(held?.port, FAKE_FREE_PORT);
        assert.notEqual(held?.token, RECORDED.token);
        assert.equal(serve.opened.length, 1);
        assert.doesNotMatch(serve.opened[0] ?? '', /stranger-code/u);
      });
    }
  });
});

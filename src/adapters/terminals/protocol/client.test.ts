import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TERMINAL_REQUESTS, type TerminalRequest } from '../../../plugin-api/index.ts';
import { TERMINAL_CONTRACT, bind, nothingTerminal, referenceTerminal, runCases, yesTerminal, type ReferenceOptions, type TerminalSubject } from '../../../conformance/index.ts';
import { terminalProtocolHost } from '../../../testing/terminal-protocol-host.ts';
import { askCapabilities, protocolTerminal, type Transport, type TransportAnswer } from './client.ts';
import { kitWorld } from './kit.ts';

/** The same terminal, reached through the protocol: its port and world served as an outside program in kit mode, the client and the kit's world in front of it. */
function overWire(subject: TerminalSubject): TerminalSubject {
  const host = terminalProtocolHost(subject.port, subject.world);
  const transport: Transport = async (line) => ({ kind: 'answered', output: await host(line) });
  return { port: protocolTerminal(transport), world: kitWorld(transport) };
}

async function failedCases(make: () => TerminalSubject): Promise<readonly string[]> {
  const results = await runCases(bind({ contract: TERMINAL_CONTRACT, make }).cases);
  return results.filter((result) => result.outcome.kind === 'failed').map((result) => result.id);
}

/** A transport that answers each method with `answers[method]` and counts the lines it was sent. */
function scripted(answers: Readonly<Record<string, string>>): { readonly transport: Transport; readonly methods: string[] } {
  const methods: string[] = [];
  const transport: Transport = (line) => {
    const request: unknown = JSON.parse(line);
    const method = typeof request === 'object' && request !== null && 'method' in request && typeof request.method === 'string' ? request.method : '';
    const id = typeof request === 'object' && request !== null && 'id' in request && typeof request.id === 'number' ? request.id : 0;
    methods.push(method);
    const result = answers[method];
    return Promise.resolve(result === undefined ? { kind: 'failed', why: 'no script' } : { kind: 'answered', output: `{"jsonrpc":"2.0","id":${id},"result":${result}}` });
  };
  return { transport, methods };
}

const CAPABLE = '{"interface":"1.0","requests":["open","focus"],"interfaces":["1.0"],"seesDraft":true}';

describe('protocolTerminal', () => {
  it('passes every case of the terminal contract against a terminal reached through the protocol', async () => {
    assert.deepEqual(await failedCases(() => overWire(referenceTerminal())), []);
  });

  const variants: readonly (readonly [string, ReferenceOptions])[] = [
    ...TERMINAL_REQUESTS.map((request): readonly [string, ReferenceOptions] => [`a lie on ${request}`, { lies: [request] }]),
    ['a terminal that serves open alone', { serves: ['open'] }],
    ['a terminal blind to drafts', { seesDraft: false }],
    ['an eager deliverer', { eager: true }],
    ['a terminal with one window', { oneWindow: true }],
  ];
  for (const [name, options] of variants) {
    it(`fails the same cases through the protocol as directly, for ${name}`, async () => {
      const direct = await failedCases(() => referenceTerminal(options));
      assert.notDeepEqual(direct, []);
      assert.deepEqual(await failedCases(() => overWire(referenceTerminal(options))), direct);
    });
  }

  for (const liar of [yesTerminal, nothingTerminal]) {
    it(`is caught through the protocol where ${liar.name} is caught directly`, async () => {
      const direct = await failedCases(liar);
      assert.notDeepEqual(direct, []);
      assert.deepEqual(await failedCases(() => overWire(liar())), direct);
    });
  }

  it('asks the program what it serves once, and runs it for no request it did not list', async () => {
    const { transport, methods } = scripted({ capabilities: CAPABLE, focus: '{"interface":"1.0","kind":"done"}' });
    const port = protocolTerminal(transport);
    const unlisted: readonly TerminalRequest[] = ['close', 'rename', 'list'];
    assert.deepEqual(await port.close('pane-1'), { kind: 'unserved' });
    assert.deepEqual(await port.rename('pane-1', 'new'), { kind: 'unserved' });
    assert.deepEqual(await port.list(), { kind: 'unserved' });
    assert.deepEqual(await port.focus('pane-1'), { kind: 'done' });
    assert.deepEqual(await port.capabilities(), { requests: ['open', 'focus'], interfaces: ['1.0'], seesDraft: true });
    assert.deepEqual(methods, ['capabilities', 'focus']);
    assert.equal(unlisted.some((request) => methods.includes(request)), false);
  });

  it('answers failed with the transport why, and claims nothing, when the program gives no first answer', async () => {
    const port = protocolTerminal(() => Promise.resolve({ kind: 'failed', why: 'the program ran out of time' }));
    assert.deepEqual(await port.focus('pane-1'), { kind: 'failed', why: 'the program ran out of time' });
    assert.deepEqual(await port.capabilities(), { requests: [], interfaces: [], seesDraft: false });
  });

  it('runs nothing past the first answer of a program that speaks no interface of our major', async () => {
    const { transport, methods } = scripted({ capabilities: '{"interface":"2.0","requests":["open","focus"],"interfaces":["2.0"],"seesDraft":true}' });
    const port = protocolTerminal(transport);
    assert.equal((await port.focus('pane-1')).kind, 'failed');
    assert.equal((await port.open({ title: 't', folder: '/w', argv: [], window: undefined, focus: 'take', identity: {}, wakeToken: 'k' })).kind, 'failed');
    assert.deepEqual(methods, ['capabilities']);
  });

  it('refuses a first answer that lists no capabilities, and a speaker of another major whose answer says 1.x', async () => {
    assert.deepEqual(await protocolTerminal(scripted({ capabilities: '{"interface":"1.0","requests":["open"]}' }).transport).focus('p'), {
      kind: 'failed',
      why: "the terminal's first answer lists no capabilities",
    });
    const other = protocolTerminal(scripted({ capabilities: '{"interface":"1.0","requests":["open"],"interfaces":["2.1"],"seesDraft":false}' }).transport);
    assert.equal((await other.focus('p')).kind, 'failed');
  });

  it('numbers each request line anew and refuses an answer to another one', async () => {
    const lines: string[] = [];
    const port = protocolTerminal((line) => {
      lines.push(line);
      return Promise.resolve({ kind: 'answered', output: lines.length === 1 ? `{"jsonrpc":"2.0","id":1,"result":${CAPABLE}}` : '{"jsonrpc":"2.0","id":1,"result":{"interface":"1.0","kind":"done"}}' });
    });
    assert.deepEqual(await port.focus('pane-1'), { kind: 'failed', why: 'the terminal answered another request than 2' });
    assert.deepEqual(
      lines.map((line) => line.endsWith('\n') && !line.slice(0, -1).includes('\n')),
      [true, true],
    );
  });
});

/** A transport whose first answer lists open, split and focus, each later request answered by `then`. */
function afterCapabilities(then: (id: number) => TransportAnswer): Transport {
  let sent = 0;
  return () => {
    sent += 1;
    return Promise.resolve(sent === 1 ? { kind: 'answered', output: '{"jsonrpc":"2.0","id":1,"result":{"interface":"1.0","requests":["open","split","focus"],"interfaces":["1.0"],"seesDraft":true}}' } : then(sent));
  };
}

describe('protocolTerminal, an open whose result never came', () => {
  const PANE = { title: 't', folder: '/w', argv: [], focus: 'take', identity: {}, wakeToken: 'k' } as const;
  const OPEN = { ...PANE, window: undefined };
  const result = (text: string) => (id: number): TransportAnswer => ({ kind: 'answered', output: `{"jsonrpc":"2.0","id":${id},${text}}` });

  const unread: readonly (readonly [string, (id: number) => TransportAnswer, string])[] = [
    ['a program that ended without a result', () => ({ kind: 'unanswered', why: 'it was stopped' }), 'it was stopped'],
    ['an answer that is no message', () => ({ kind: 'answered', output: 'opened!' }), "the terminal's answer is not a JSON-RPC 2.0 message"],
    ['no output at all', () => ({ kind: 'answered', output: '' }), "the terminal's answer is not a JSON-RPC 2.0 message"],
    ['an answer to another request', () => ({ kind: 'answered', output: '{"jsonrpc":"2.0","id":9,"result":{"interface":"1.0","kind":"opened","pane":"p1"}}' }), 'the terminal answered another request than 2'],
    ['an opened with no pane id', result('"result":{"interface":"1.0","kind":"opened"}'), "the terminal's answer to open is not one the protocol has"],
    ['a kind the protocol lacks', result('"result":{"interface":"1.0","kind":"queued"}'), "the terminal's answer to open is not one the protocol has"],
  ];
  for (const [name, then, why] of unread) {
    it(`answers unanswered for ${name}, since the pane may have opened, and failed for any other request`, async () => {
      assert.deepEqual(await protocolTerminal(afterCapabilities(then)).open(OPEN), { kind: 'unanswered', why });
      assert.equal((await protocolTerminal(afterCapabilities(then)).split(PANE)).kind, 'failed');
      assert.equal((await protocolTerminal(afterCapabilities(then)).focus('p1')).kind, 'failed');
    });
  }

  const told: readonly (readonly [string, (id: number) => TransportAnswer, string])[] = [
    ['a program that never started', () => ({ kind: 'failed', why: 'it would not start' }), 'it would not start'],
    ['a refused request', result('"error":{"code":1,"message":"no window"}'), 'the terminal refused the request: no window'],
    ["the terminal's own failed", result('"result":{"interface":"1.0","kind":"failed","why":"no window"}'), 'no window'],
  ];
  for (const [name, then, why] of told) {
    it(`answers failed for ${name}, since no pane opened`, async () => {
      assert.deepEqual(await protocolTerminal(afterCapabilities(then)).open(OPEN), { kind: 'failed', why });
    });
  }

  it('quotes no wake token a program repeats, and hands it to the transport for what that quotes', async () => {
    const token = 'aB1-'.repeat(11);
    const refused = afterCapabilities(result(`"error":{"code":1,"message":"bad request ${token}"}`));
    assert.deepEqual(await protocolTerminal(refused).open({ ...OPEN, wakeToken: token }), { kind: 'failed', why: 'the terminal refused the request: bad request [token]' });
    const why = `"interface":"1.0","why":"no pane for ${token}"`;
    const { transport } = scripted({
      capabilities: '{"interface":"1.0","requests":["open","split","deliver"],"interfaces":["1.0"],"seesDraft":true}',
      open: `{${why},"kind":"failed"}`,
      split: `{${why},"kind":"failed"}`,
      deliver: `{${why},"kind":"refused"}`,
    });
    const secrets: (string | undefined)[] = [];
    const port = protocolTerminal((line, secret) => {
      secrets.push(secret);
      return transport(line, secret);
    });
    assert.deepEqual(await port.open({ ...OPEN, wakeToken: token }), { kind: 'failed', why: 'no pane for [token]' });
    assert.deepEqual(await port.split({ ...PANE, wakeToken: token }), { kind: 'failed', why: 'no pane for [token]' });
    assert.deepEqual(await port.deliver('p1', { token, text: 'hi' }), { kind: 'refused', why: 'no pane for [token]' });
    assert.deepEqual(secrets, [undefined, token, token, token]);
  });

  it('answers failed when the first answer never came, since no open was sent', async () => {
    const lines: string[] = [];
    const port = protocolTerminal((line) => {
      lines.push(line);
      return Promise.resolve({ kind: 'unanswered', why: 'it was stopped' });
    });
    assert.deepEqual(await port.open(OPEN), { kind: 'failed', why: 'it was stopped' });
    assert.deepEqual(await protocolTerminal(() => Promise.resolve({ kind: 'answered', output: 'hello' })).open(OPEN), { kind: 'failed', why: "the terminal's answer is not a JSON-RPC 2.0 message" });
    assert.equal(lines.length, 1);
  });
});

describe('askCapabilities', () => {
  it('tells what a program serves and speaks, whatever majors it lists, in one run', async () => {
    const { transport, methods } = scripted({ capabilities: '{"interface":"1.0","requests":["open","focus"],"interfaces":["2.0"],"seesDraft":true}' });
    assert.deepEqual(await askCapabilities(transport), { kind: 'known', capabilities: { requests: ['open', 'focus'], interfaces: ['2.0'], seesDraft: true } });
    assert.deepEqual(methods, ['capabilities']);
  });

  it('tells what of a secretEnv it could not read beside what the program serves', async () => {
    const answer = (secretEnv: string): Transport => scripted({ capabilities: `{"interface":"1.0","requests":[],"interfaces":["1.0"],"seesDraft":true,"secretEnv":${secretEnv}}` }).transport;
    const capabilities = { requests: [], interfaces: ['1.0'], seesDraft: true };
    assert.deepEqual(await askCapabilities(answer('["TERM_KEY"]')), { kind: 'known', capabilities: { ...capabilities, secretEnv: ['TERM_KEY'] } });
    assert.deepEqual(await askCapabilities(answer('"TERM_KEY"')), { kind: 'known', capabilities, secretEnvUnread: 'secretEnv, which is no list' });
  });

  it('answers failed with the transport why, or when the answer lists no capabilities', async () => {
    assert.deepEqual(await askCapabilities(() => Promise.resolve({ kind: 'failed', why: 'it would not start' })), { kind: 'failed', why: 'it would not start' });
    assert.deepEqual(await askCapabilities(scripted({ capabilities: '{"interface":"1.0"}' }).transport), {
      kind: 'failed',
      why: "the terminal's first answer lists no capabilities",
    });
  });
});

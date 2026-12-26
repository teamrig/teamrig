import assert from 'node:assert/strict';
import { askTakes, type AskAnswer, type AskKind, type DrivenProgramStarter, type DrivenSession, type DriverEvent, type DriverStart, type HostAsk, type HostDriver, type ShellEnd } from '../../plugin-api/index.ts';
import { defineContract, type ContractCase, type Subject } from '../contract.ts';

/** One thing the host's program was sent, as the host understood it. */
export type HostReceived =
  | { readonly kind: 'message'; readonly text: string }
  | { readonly kind: 'interrupt' }
  | { readonly kind: 'answer'; readonly answer: AskAnswer };

/**
 * The host's side of a session, which a case scripts: a stand-in for the host's program that speaks its real protocol.
 * A message starts its turn, an interrupt ends that turn as interrupted, and the rest it does only when told to here.
 */
export interface ScriptedHost {
  /** Ends the running turn as completed, `text` its final text. */
  answers(text: string): void;
  /** Ends the running turn as failed on `error`. */
  fails(error: string): void;
  /** Asks one thing during the running turn; `options` are a question's, empty for every other kind. */
  asks(kind: AskKind, text: string, options: readonly string[]): void;
  /** Takes back the ask it made last. Left out for a host that never takes one back. */
  takesBack?(): void;
  /** Ends the program on its own, as `end`. */
  dies(end: ShellEnd): void;
  /** Everything the program was sent so far, in order. */
  received(): readonly HostReceived[];
  /** Done once the host has read all it was sent and the driver all the host said. */
  settled(): Promise<void>;
}

/** One host program for one session: a case starts it once. */
export interface DriverWorld {
  /** How the session starts, as a new one. */
  readonly start: DriverStart;
  readonly program: DrivenProgramStarter;
  /** The conversation a new session of the host is. */
  readonly conversation: string;
  /** An earlier conversation of the host, which a start can go on in. */
  readonly earlier: string;
  /** The kinds of ask this host makes. */
  readonly asks: readonly AskKind[];
  readonly host: ScriptedHost;
}

export type DriverSubject = Subject<HostDriver, DriverWorld>;
export type DriverCase = ContractCase<HostDriver, DriverWorld, 'host'>;

/** An answer of every kind there is, the one a case gives first where an ask takes more than one. */
const ANSWERS: readonly AskAnswer[] = [{ kind: 'allow' }, { kind: 'text', text: 'the second' }, { kind: 'retry' }, { kind: 'deny', reason: 'not this one' }, { kind: 'stop' }];

interface Running {
  readonly session: DrivenSession;
  /** What the driver told so far. */
  readonly told: readonly DriverEvent[];
}

/** Starts the world's session, or goes on in the conversation `resume`, and sends the message its first turn is on. */
async function inTurn({ port, world }: DriverSubject, resume?: string): Promise<Running> {
  const told: DriverEvent[] = [];
  const session = await port.start({ ...world.start, resume }, { program: world.program, tell: (event) => void told.push(event) });
  assert.equal((await session.send('do the first thing')).kind, 'delivered', 'the first message is not delivered');
  await world.host.settled();
  return { session, told };
}

function kindsOf(told: readonly DriverEvent[]): readonly string[] {
  return told.map((event) => (event.kind === 'turn-end' ? `${event.kind} ${event.result}` : event.kind));
}

function answersIn(world: DriverWorld): readonly AskAnswer[] {
  return world.host.received().flatMap((one) => (one.kind === 'answer' ? [one.answer] : []));
}

/** Has the host ask one thing of `kind`, and hands back the ask the driver told. */
async function asked(world: DriverWorld, { told }: Running, kind: AskKind): Promise<HostAsk> {
  const before = told.length;
  const text = `the ${kind} in question`;
  const options = kind === 'question' ? ['the first', 'the second'] : [];
  world.host.asks(kind, text, options);
  await world.host.settled();
  const asks = told.slice(before).flatMap((event) => (event.kind === 'ask' ? [event.ask] : []));
  assert.equal(asks.length, 1, `one ${kind} asked is told as ${asks.length} asks`);
  const [ask] = asks;
  assert.ok(ask !== undefined);
  assert.equal(ask.kind, kind);
  assert.ok(ask.text.includes(text), `the ask does not hold what the host asked: ${JSON.stringify(ask.text)}`);
  assert.deepEqual(ask.options, options);
  return ask;
}

const CASES: readonly DriverCase[] = [
  {
    id: 'driver.no-program',
    title: 'refuses a start whose program cannot start, and tells nothing of it',
    features: ['sessions.headless'],
    run: async ({ port, world }) => {
      const told: DriverEvent[] = [];
      const program: DrivenProgramStarter = () => Promise.reject(new Error('no such program'));
      await assert.rejects(port.start(world.start, { program, tell: (event) => void told.push(event) }), 'a session with no program is started');
      assert.deepEqual(told, []);
    },
  },
  {
    id: 'driver.turn',
    title: "hands the host each message, and tells the new conversation once, then each turn's final text and its end",
    features: ['sessions.headless'],
    run: async (subject) => {
      const { world } = subject;
      const { session, told } = await inTurn(subject);
      world.host.answers('the first is done');
      await world.host.settled();
      assert.equal((await session.send('and the next')).kind, 'delivered');
      await world.host.settled();
      world.host.answers('so is the next');
      await world.host.settled();
      assert.deepEqual(kindsOf(told), ['started', 'answer', 'turn-end completed', 'answer', 'turn-end completed']);
      assert.deepEqual(told[0], { kind: 'started', conversation: world.conversation });
      assert.deepEqual(told.flatMap((event) => (event.kind === 'answer' ? [event.text] : [])), ['the first is done', 'so is the next']);
      assert.deepEqual(world.host.received(), [{ kind: 'message', text: 'do the first thing' }, { kind: 'message', text: 'and the next' }]);
    },
  },
  {
    id: 'driver.resume',
    title: 'goes on in the conversation a start names',
    features: ['sessions.headless'],
    run: async (subject) => {
      const { world } = subject;
      const { told } = await inTurn(subject, world.earlier);
      world.host.answers('as before');
      await world.host.settled();
      assert.deepEqual(told.filter((event) => event.kind === 'started'), [{ kind: 'started', conversation: world.earlier }]);
    },
  },
  {
    id: 'driver.failed-turn',
    title: 'tells a turn that failed as failed, with the error the host gave',
    features: ['sessions.headless'],
    run: async (subject) => {
      const { world } = subject;
      const { told } = await inTurn(subject);
      world.host.fails('the model is overloaded');
      await world.host.settled();
      const ends = told.flatMap((event) => (event.kind === 'turn-end' ? [event] : []));
      assert.equal(ends.length, 1, `one failed turn is told as ${ends.length} ends`);
      const [end] = ends;
      assert.ok(end?.result === 'failed', `a failed turn is told as ${end?.result ?? 'nothing'}`);
      assert.ok(end.error.includes('the model is overloaded'), `the error is not the host's: ${JSON.stringify(end.error)}`);
    },
  },
  {
    id: 'driver.ask-once',
    title: 'tells each ask whole, under an id of its own, and hands the host one answer to it, never a second',
    features: ['sessions.headless'],
    run: async (subject) => {
      const { world } = subject;
      const running = await inTurn(subject);
      const ids = new Set<string>();
      const given: AskAnswer[] = [];
      for (const kind of world.asks) {
        const ask = await asked(world, running, kind);
        assert.ok(!ids.has(ask.id), `two asks share the id ${ask.id}`);
        ids.add(ask.id);
        const answer = ANSWERS.find((one) => askTakes(kind, one));
        if (answer === undefined) {
          continue;
        }
        assert.equal((await running.session.answer(ask.id, answer)).kind, 'delivered', `the answer to a ${kind} is not delivered`);
        given.push(answer);
        assert.equal((await running.session.answer(ask.id, answer)).kind, 'refused', `a second answer to one ${kind} is not refused`);
        await world.host.settled();
        assert.deepEqual(answersIn(world), given);
      }
    },
  },
  {
    id: 'driver.ask-misfit',
    title: 'refuses an answer an ask does not take or that names no open ask, hands the host none of it, and leaves the ask open',
    features: ['sessions.headless'],
    run: async (subject) => {
      const { world } = subject;
      const running = await inTurn(subject);
      const given: AskAnswer[] = [];
      for (const kind of world.asks) {
        const ask = await asked(world, running, kind);
        for (const misfit of ANSWERS.filter((one) => !askTakes(kind, one))) {
          assert.equal((await running.session.answer(ask.id, misfit)).kind, 'refused', `the answer ${misfit.kind} to a ${kind} is not refused`);
        }
        const answer = ANSWERS.find((one) => askTakes(kind, one));
        if (answer !== undefined) {
          assert.equal((await running.session.answer(`${ask.id}-of-no-ask`, answer)).kind, 'refused', 'an answer to an ask never made is not refused');
          await world.host.settled();
          assert.deepEqual(answersIn(world), given, 'a refused answer reached the host');
          assert.equal((await running.session.answer(ask.id, answer)).kind, 'delivered', `a ${kind} takes no answer after a refused one`);
          given.push(answer);
        }
        await world.host.settled();
        assert.deepEqual(answersIn(world), given);
      }
    },
  },
  {
    id: 'driver.ask-gone',
    title: 'tells an ask the host took back, and refuses an answer to it',
    features: ['sessions.headless'],
    run: async (subject) => {
      const { world } = subject;
      const kind = world.asks.find((one) => ANSWERS.some((answer) => askTakes(one, answer)));
      if (world.host.takesBack === undefined || kind === undefined) {
        return;
      }
      const running = await inTurn(subject);
      const ask = await asked(world, running, kind);
      world.host.takesBack();
      await world.host.settled();
      assert.deepEqual(running.told.filter((event) => event.kind === 'ask-gone'), [{ kind: 'ask-gone', id: ask.id }]);
      for (const answer of ANSWERS) {
        assert.equal((await running.session.answer(ask.id, answer)).kind, 'refused', `the answer ${answer.kind} to an ask taken back is not refused`);
      }
      await world.host.settled();
      assert.deepEqual(answersIn(world), []);
    },
  },
  {
    id: 'driver.interrupt',
    title: 'stops the running turn, tells its end as interrupted, and goes on with the next message',
    features: ['sessions.headless'],
    run: async (subject) => {
      const { world } = subject;
      const { session, told } = await inTurn(subject);
      assert.equal((await session.interrupt()).kind, 'delivered');
      await world.host.settled();
      assert.deepEqual(kindsOf(told).filter((kind) => kind.startsWith('turn-end')), ['turn-end interrupted']);
      assert.equal((await session.send('do this instead')).kind, 'delivered');
      await world.host.settled();
      assert.deepEqual(world.host.received(), [{ kind: 'message', text: 'do the first thing' }, { kind: 'interrupt' }, { kind: 'message', text: 'do this instead' }]);
    },
  },
  {
    id: 'driver.died',
    title: 'tells once, and last, that the program ended on its own, and refuses all that comes after, an answer to an open ask too',
    features: ['sessions.headless'],
    run: async (subject) => {
      const { world } = subject;
      const running = await inTurn(subject);
      const { session, told } = running;
      const open: HostAsk[] = [];
      for (const kind of world.asks.slice(0, 1)) {
        open.push(await asked(world, running, kind));
      }
      const before = world.host.received();
      const end: ShellEnd = { kind: 'exited', code: 3 };
      world.host.dies(end);
      await world.host.settled();
      assert.deepEqual(told.filter((event) => event.kind === 'ended'), [{ kind: 'ended', end }]);
      for (const ask of open) {
        for (const answer of ANSWERS) {
          assert.equal((await session.answer(ask.id, answer)).kind, 'refused', 'an answer to a program that is gone is not refused');
        }
      }
      assert.equal((await session.send('are you there')).kind, 'refused', 'a message to a program that is gone is not refused');
      assert.equal((await session.interrupt()).kind, 'refused', 'an interrupt of a program that is gone is not refused');
      await session.stop();
      await world.host.settled();
      assert.equal(told.at(-1)?.kind, 'ended', 'something is told after the end');
      assert.equal(told.filter((event) => event.kind === 'ended').length, 1, 'the end is told twice');
      assert.deepEqual(world.host.received(), before);
    },
  },
  {
    id: 'driver.stop',
    title: 'ends the program, its end told by the time the stop is done, and takes a second stop as done',
    features: ['sessions.headless'],
    run: async (subject) => {
      const { world } = subject;
      const { session, told } = await inTurn(subject);
      await session.stop();
      assert.equal(told.at(-1)?.kind, 'ended', 'the stop is done before the end is told');
      await session.stop();
      assert.equal((await session.send('one more')).kind, 'refused', 'a message to a stopped session is not refused');
      await world.host.settled();
      assert.equal(told.at(-1)?.kind, 'ended', 'something is told after the end');
      assert.equal(told.filter((event) => event.kind === 'ended').length, 1, 'the end is told twice');
    },
  },
];

/** The liars' world: a host no liar ever starts, so it hears nothing and what it says reaches nobody. */
const WORLD: DriverWorld = {
  start: { name: 'one', model: undefined, effort: undefined, resume: undefined, settingsFile: undefined, sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false, writeFolders: [], folder: '/work/one' },
  program: () => Promise.reject(new Error('a liar starts no program')),
  conversation: 'conversation-one',
  earlier: 'conversation-zero',
  asks: ['permission', 'question'],
  host: {
    answers: () => undefined,
    fails: () => undefined,
    asks: () => undefined,
    takesBack: () => undefined,
    dies: () => undefined,
    received: () => [],
    settled: () => Promise.resolve(),
  },
};

const DELIVERED = { kind: 'delivered' } as const;

/** A session that says every call was delivered; `onSend` is what a message sets off. */
function agreeing(onSend: () => void): DrivenSession {
  return {
    send: () => {
      onSend();
      return Promise.resolve(DELIVERED);
    },
    interrupt: () => Promise.resolve(DELIVERED),
    answer: () => Promise.resolve(DELIVERED),
    stop: () => Promise.resolve(),
  };
}

/** A liar that claims the port, says all is delivered and tells nothing. */
export function nothingDriver(): DriverSubject {
  return { world: WORLD, port: { start: () => Promise.resolve(agreeing(() => undefined)) } };
}

/** A liar that ends every turn at once as completed, with one fixed answer, in one fixed conversation. */
export function yesDriver(): DriverSubject {
  return {
    world: WORLD,
    port: {
      start: (_start, { tell }) => {
        tell({ kind: 'started', conversation: 'any' });
        return Promise.resolve(
          agreeing(() => {
            tell({ kind: 'answer', text: 'yes' });
            tell({ kind: 'turn-end', result: 'completed', usage: undefined });
          }),
        );
      },
    },
  };
}

/** What a host's driver must do for teamrig to run a session of that host with no tab. */
export const DRIVER_CONTRACT = defineContract<HostDriver, DriverWorld, 'host'>({
  port: 'driver',
  side: 'host',
  cases: CASES,
  liars: [nothingDriver, yesDriver],
});

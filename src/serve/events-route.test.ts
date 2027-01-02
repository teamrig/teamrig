import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeBodyReader, stayingCaller } from '../testing/serve-request.ts';
import { changedFrame, helloFrame, type DocumentRevision } from '../interface/index.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { SECURITY_HEADERS } from './app.ts';
import { EVENTS_PATH, eventsRoute, KEEPALIVE_MS, type FollowLooks, type FollowOutcome } from './events-route.ts';
import type { ServeReply, ServeRequest, StreamSink } from './listener.ts';

const PASS_MS = 1_000;

function request(query: string, method = 'GET'): ServeRequest {
  return { method, path: EVENTS_PATH, query: new URLSearchParams(query), headers: new Map(), readBody: fakeBodyReader(), left: stayingCaller() };
}

function revisions(tasks: string, plan: string): DocumentRevision[] {
  return [{ document: 'tasks', revision: tasks }, { document: 'plan', revision: plan }];
}

/** Looks that answer the revisions they are given, due whenever told, and that keep how often they looked. */
class ScriptedLooks implements FollowLooks {
  now: readonly DocumentRevision[];
  isDue = true;
  failing = false;
  looked = 0;
  closed = false;

  constructor(now: readonly DocumentRevision[]) {
    this.now = now;
  }

  due(): boolean {
    return this.isDue;
  }

  async look(): Promise<readonly DocumentRevision[]> {
    this.looked += 1;
    if (this.failing) {
      throw new Error('a register file could not be read');
    }
    return this.now;
  }

  close(): void {
    this.closed = true;
  }
}

/** A sleep that returns only when the spec steps it, moving the clock by what was slept. */
class SteppedSleep {
  readonly clock = new FakeClock(0);
  #wake: (() => void) | undefined;
  #slept: (() => void) | undefined;
  #sleeping = new Promise<void>((done) => {
    this.#slept = done;
  });

  readonly sleep = (ms: number): Promise<void> => new Promise((done) => {
    this.#wake = () => {
      this.clock.advance(ms);
      done();
    };
    this.#slept?.();
  });

  /** Waits until the watcher sleeps. */
  async asleep(): Promise<void> {
    await this.#sleeping;
  }

  /** Ends the wait the watcher sleeps in, then waits until it sleeps again. */
  async step(): Promise<void> {
    await this.wake();
    await this.asleep();
  }

  /** Ends the wait the watcher sleeps in, and lets it run without waiting for its next sleep. */
  async wake(): Promise<void> {
    await this.asleep();
    const wake = this.#wake;
    this.#wake = undefined;
    this.#sleeping = new Promise<void>((done) => {
      this.#slept = done;
    });
    wake?.();
    await new Promise<void>((done) => setImmediate(done));
  }
}

/** A stream sink that keeps what was written and whether it was ended. */
class KeptSink implements StreamSink {
  readonly written: string[] = [];
  ended = false;

  write(text: string): void {
    this.written.push(text);
  }

  end(): void {
    this.ended = true;
  }

  frames(): unknown[] {
    return this.written.filter((text) => text.startsWith('data: ')).map((text) => JSON.parse(text.slice('data: '.length)));
  }
}

function streamOf(reply: ServeReply): Extract<ServeReply, { kind: 'stream' }> {
  assert.equal(reply.kind, 'stream');
  return reply;
}

function answerOf(reply: ServeReply): Extract<ServeReply, { kind: 'answer' }> {
  assert.equal(reply.kind, 'answer');
  return reply;
}

/** The route over scripted looks, with each query it opened kept. */
function routeOver(outcomes: () => FollowOutcome): { readonly opened: string[]; readonly sleeper: SteppedSleep; readonly route: ReturnType<typeof eventsRoute> } {
  const opened: string[] = [];
  const sleeper = new SteppedSleep();
  const route = eventsRoute({
    open: async (query) => {
      opened.push(query.toString());
      return outcomes();
    },
    sleep: sleeper.sleep,
    clock: sleeper.clock,
    passMs: PASS_MS,
  });
  return { opened, sleeper, route };
}

const hello = (documents: DocumentRevision[]): object => helloFrame(documents);
const changed = (documents: DocumentRevision[]): object | undefined => changedFrame(documents);

describe('eventsRoute', () => {
  it('streams hello first, then a changed frame naming only the moved documents, under the security headers', async () => {
    const looks = new ScriptedLooks(revisions('t1', 'p1'));
    const { sleeper, route } = routeOver(() => ({ kind: 'looks', looks }));
    const reply = streamOf(await route(request('team=app')));
    const sink = new KeptSink();
    reply.start(sink);
    await sleeper.asleep();
    looks.now = revisions('t2', 'p1');
    await sleeper.step();
    await sleeper.step();
    assert.deepEqual(sink.frames(), [hello(revisions('t1', 'p1')), changed([{ document: 'tasks', revision: 't2' }])]);
    assert.equal(reply.headers['content-type'], 'text/event-stream; charset=utf-8');
    assert.equal(reply.headers['cache-control'], 'no-store');
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      assert.equal(reply.headers[name], value);
    }
  });

  it('looks only when a look is due', async () => {
    const looks = new ScriptedLooks(revisions('t1', 'p1'));
    const { sleeper, route } = routeOver(() => ({ kind: 'looks', looks }));
    streamOf(await route(request('team=app'))).start(new KeptSink());
    await sleeper.asleep();
    looks.isDue = false;
    await sleeper.step();
    await sleeper.step();
    assert.equal(looks.looked, 1);
  });

  it('shares one watcher among the pages following one query, its keys in any order, and greets a later one with the revisions held', async () => {
    const looks = new ScriptedLooks(revisions('t1', 'p1'));
    const { opened, sleeper, route } = routeOver(() => ({ kind: 'looks', looks }));
    const first = new KeptSink();
    streamOf(await route(request('team=app&session=ui'))).start(first);
    await sleeper.asleep();
    looks.now = revisions('t2', 'p1');
    await sleeper.step();
    const second = new KeptSink();
    streamOf(await route(request('session=ui&team=app'))).start(second);
    looks.now = revisions('t2', 'p2');
    await sleeper.step();
    assert.deepEqual(opened, ['team=app&session=ui']);
    assert.deepEqual(second.frames(), [hello(revisions('t2', 'p1')), changed([{ document: 'plan', revision: 'p2' }])]);
    assert.equal(first.frames().length, 3);
  });

  it('stops looking once the last page leaves, and opens the query afresh for the next page', async () => {
    const looks = new ScriptedLooks(revisions('t1', 'p1'));
    const { opened, sleeper, route } = routeOver(() => ({ kind: 'looks', looks }));
    const leaveFirst = streamOf(await route(request('team=app'))).start(new KeptSink());
    const leaveSecond = streamOf(await route(request('team=app'))).start(new KeptSink());
    await sleeper.asleep();
    leaveFirst();
    assert.equal(looks.closed, false);
    leaveSecond();
    await sleeper.wake();
    assert.deepEqual([looks.closed, looks.looked], [true, 1]);
    looks.now = revisions('t3', 'p3');
    const sink = new KeptSink();
    streamOf(await route(request('team=app'))).start(sink);
    await sleeper.asleep();
    assert.deepEqual([opened.length, sink.frames()], [2, [hello(revisions('t3', 'p3'))]]);
  });

  it('writes a keepalive comment once a stream has been quiet for the keepalive wait, and not before', async () => {
    const looks = new ScriptedLooks(revisions('t1', 'p1'));
    const { sleeper, route } = routeOver(() => ({ kind: 'looks', looks }));
    const sink = new KeptSink();
    streamOf(await route(request('team=app'))).start(sink);
    await sleeper.asleep();
    for (let slept = PASS_MS; slept < KEEPALIVE_MS; slept += PASS_MS) {
      await sleeper.step();
    }
    assert.equal(sink.written.length, 1);
    await sleeper.step();
    assert.deepEqual(sink.written.slice(1), [': keepalive\n\n']);
  });

  it('ends every stream when a look fails, writing none of its reason, and opens the query afresh after', async () => {
    const looks = new ScriptedLooks(revisions('t1', 'p1'));
    const { opened, sleeper, route } = routeOver(() => ({ kind: 'looks', looks }));
    const sinks = [new KeptSink(), new KeptSink()];
    for (const sink of sinks) {
      streamOf(await route(request('team=app'))).start(sink);
    }
    await sleeper.asleep();
    looks.failing = true;
    await sleeper.wake();
    assert.deepEqual(sinks.map((sink) => [sink.ended, sink.written.length]), [[true, 1], [true, 1]]);
    assert.equal(looks.closed, true);
    looks.failing = false;
    streamOf(await route(request('team=app'))).start(new KeptSink());
    assert.equal(opened.length, 2);
  });

  it('ends at once a stream started on a watcher that stopped after the route answered', async () => {
    const looks = new ScriptedLooks(revisions('t1', 'p1'));
    const { route } = routeOver(() => ({ kind: 'looks', looks }));
    const late = streamOf(await route(request('team=app')));
    streamOf(await route(request('team=app'))).start(new KeptSink())();
    const sink = new KeptSink();
    late.start(sink);
    assert.deepEqual([sink.ended, sink.written], [true, []]);
  });

  it('answers a query events cannot take with its words, one it refuses with REFUSED, both 400, and any other method 405', async () => {
    const usage = answerOf(await routeOver(() => ({ kind: 'usage', message: 'unknown query key "x"' })).route(request('x=1')));
    const refused = answerOf(await routeOver(() => ({ kind: 'refused', message: 'no team "nope"' })).route(request('team=nope')));
    const posted = routeOver(() => ({ kind: 'usage', message: 'unused' }));
    const post = answerOf(await posted.route(request('team=app', 'POST')));
    assert.deepEqual(
      [usage.status, usage.body, refused.status, refused.body, post.status, posted.opened],
      [400, 'unknown query key "x"\n', 400, 'REFUSED no team "nope"\n', 405, []],
    );
  });

  it('opens a refused query again on the next ask, holding no refusal', async () => {
    let outcome: FollowOutcome = { kind: 'refused', message: 'no team "app" yet' };
    const { opened, route } = routeOver(() => outcome);
    answerOf(await route(request('team=app')));
    outcome = { kind: 'looks', looks: new ScriptedLooks(revisions('t1', 'p1')) };
    streamOf(await route(request('team=app')));
    assert.equal(opened.length, 2);
  });
});

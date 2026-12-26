import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ASK_KINDS, askTakes, type AskAnswer, type AskKind, type DrivenProgram, type DriverDelivery, type HostDriver, type ShellEnd } from '../../plugin-api/index.ts';
import { bind, runCases } from '../contract.ts';
import { DRIVER_CONTRACT, type DriverSubject, type DriverWorld, type HostReceived } from './driver.ts';

/** A program held in memory: `hears` takes each line written to it, and `print` is a line it prints. */
class LineProgram implements DrivenProgram {
  readonly end: Promise<ShellEnd>;
  readonly lines: AsyncIterable<string>;
  readonly #hears: (line: string) => void;
  readonly #printed: string[] = [];
  #finish: (end: ShellEnd) => void = () => undefined;
  #wake: () => void = () => undefined;
  #over = false;

  constructor(hears: (line: string) => void) {
    this.#hears = hears;
    this.end = new Promise((finish) => {
      this.#finish = finish;
    });
    this.lines = this.#read();
  }

  write(text: string): Promise<void> {
    if (this.#over) {
      return Promise.reject(new Error('the input is closed'));
    }
    this.#hears(text);
    return Promise.resolve();
  }

  closeInput(): void {
    this.finish({ kind: 'exited', code: 0 });
  }

  kill(): void {
    this.finish({ kind: 'signal', signal: 'SIGKILL' });
  }

  print(line: string): void {
    this.#printed.push(line);
    this.#wake();
  }

  finish(end: ShellEnd): void {
    this.#over = true;
    this.#finish(end);
    this.#wake();
  }

  async *#read(): AsyncGenerator<string> {
    for (;;) {
      const line = this.#printed.shift();
      if (line !== undefined) {
        yield line;
      } else if (this.#over) {
        return;
      } else {
        await new Promise<void>((wake) => {
          this.#wake = wake;
        });
      }
    }
  }
}

function answerOf(kind: string, text: string): AskAnswer {
  switch (kind) {
    case 'allow':
    case 'retry':
    case 'stop':
      return { kind };
    case 'deny':
      return { kind, reason: text === '' ? undefined : text };
    default:
      return { kind: 'text', text };
  }
}

/** A made-up host that speaks tab-separated lines, and names its conversation only once its first message came. */
function lineWorld(): DriverWorld {
  const received: HostReceived[] = [];
  let conversation = 'conversation-new';
  let named = false;
  let asks = 0;
  const program = new LineProgram((line) => {
    const [word = '', first = '', second = '', third = ''] = line.split('\t');
    if (word === 'say') {
      received.push({ kind: 'message', text: first });
      if (!named) {
        named = true;
        program.print(`conversation\t${conversation}`);
      }
    } else if (word === 'interrupt') {
      received.push({ kind: 'interrupt' });
      program.print('interrupted');
    } else {
      received.push({ kind: 'answer', answer: answerOf(second, third) });
    }
  });
  return {
    start: { name: undefined, model: undefined, effort: undefined, resume: undefined, settingsFile: undefined, sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false, writeFolders: [], folder: '/work/one' },
    program: ([flag, resumed]) => {
      conversation = flag === '--resume' && resumed !== undefined ? resumed : conversation;
      return Promise.resolve(program);
    },
    conversation,
    earlier: 'conversation-earlier',
    asks: ASK_KINDS,
    host: {
      answers: (text) => {
        program.print(`answer\t${text}`);
        program.print('done');
      },
      fails: (error) => program.print(`failed\t${error}`),
      asks: (kind, text, options) => {
        asks += 1;
        program.print(['ask', `ask-${asks}`, kind, text, ...options].join('\t'));
      },
      takesBack: () => program.print(`gone\task-${asks}`),
      dies: (end) => program.finish(end),
      received: () => [...received],
      // Both sides run on promises alone, and every promise that is ready runs before the next immediate.
      settled: () =>
        new Promise((done) => {
          setImmediate(done);
        }),
    },
  };
}

/** One thing a driver of the made-up host can get wrong. */
type Flaw = 'forgets-resume' | 'fails-as-completed' | 'answers-twice' | 'sends-misfits' | 'keeps-gone-asks' | 'interrupts-as-completed' | 'ends-silently' | 'stops-early' | 'starts-without-program';

const refused = (reason: string): DriverDelivery => ({ kind: 'refused', reason });

/** A driver of the made-up host, honest but for `flaw`. */
function lineDriver(flaw?: Flaw): HostDriver {
  return {
    start: async (start, { program, tell }) => {
      const args = start.resume === undefined || flaw === 'forgets-resume' ? [] : ['--resume', start.resume];
      const started = program(args);
      const host = await (flaw === 'starts-without-program' ? started.catch(() => new LineProgram(() => undefined)) : started);
      const open = new Map<string, AskKind>();
      let over = false;
      const write = async (line: string): Promise<DriverDelivery> => {
        if (over) {
          return refused('the session ended');
        }
        try {
          await host.write(line);
          return { kind: 'delivered' };
        } catch {
          return { kind: 'unknown', reason: 'the program closed its input' };
        }
      };
      const hear = (line: string): void => {
        const [word = '', first = '', second = '', third = '', ...options] = line.split('\t');
        switch (word) {
          case 'conversation':
            return tell({ kind: 'started', conversation: first });
          case 'answer':
            return tell({ kind: 'answer', text: first });
          case 'done':
            return tell({ kind: 'turn-end', result: 'completed', usage: undefined });
          case 'interrupted':
            return tell({ kind: 'turn-end', result: flaw === 'interrupts-as-completed' ? 'completed' : 'interrupted', usage: undefined });
          case 'failed':
            return tell(flaw === 'fails-as-completed' ? { kind: 'turn-end', result: 'completed', usage: undefined } : { kind: 'turn-end', result: 'failed', usage: undefined, error: first });
          case 'gone':
            if (flaw !== 'keeps-gone-asks') {
              open.delete(first);
            }
            return tell({ kind: 'ask-gone', id: first });
          default: {
            const kind = ASK_KINDS.find((one) => one === second);
            assert.ok(kind !== undefined, `the made-up host said ${line}`);
            open.set(first, kind);
            return tell({ kind: 'ask', ask: { id: first, kind, text: third, options } });
          }
        }
      };
      const reading = (async () => {
        for await (const line of host.lines) {
          hear(line);
        }
        over = true;
        const end = await host.end;
        if (flaw !== 'ends-silently') {
          tell({ kind: 'ended', end });
        }
      })();
      return {
        send: (text) => write(`say\t${text}`),
        interrupt: () => write('interrupt'),
        answer: async (id, answer) => {
          const kind = open.get(id);
          if (kind === undefined || (flaw !== 'sends-misfits' && !askTakes(kind, answer))) {
            return refused('no open ask takes this answer');
          }
          if (flaw !== 'answers-twice') {
            open.delete(id);
          }
          const text = answer.kind === 'text' ? answer.text : answer.kind === 'deny' ? (answer.reason ?? '') : '';
          return write(`reply\t${id}\t${answer.kind}\t${text}`);
        },
        stop: async () => {
          host.closeInput();
          if (flaw !== 'stops-early') {
            await reading;
          }
        },
      };
    },
  };
}

/** The cases a driver of the made-up host fails, each new case with a new host. */
async function failedBy(flaw?: Flaw): Promise<readonly string[]> {
  const make = (): DriverSubject => ({ port: lineDriver(flaw), world: lineWorld() });
  const results = await runCases(bind({ contract: DRIVER_CONTRACT, make }).cases);
  return results.flatMap(({ id, outcome }) => (outcome.kind === 'failed' ? [id] : []));
}

describe('the driver contract (T7984)', () => {
  it('passes an honest driver of a host that makes every kind of ask', async () => {
    const results = await runCases(bind({ contract: DRIVER_CONTRACT, make: () => ({ port: lineDriver(), world: lineWorld() }) }).cases);
    assert.deepEqual(results.filter(({ outcome }) => outcome.kind === 'failed'), []);
    assert.equal(results.length, DRIVER_CONTRACT.cases.length);
  });

  it('passes an honest driver of a host that asks nothing and takes nothing back', async () => {
    const make = (): DriverSubject => {
      const world = lineWorld();
      const { takesBack: _never, ...host } = world.host;
      return { port: lineDriver(), world: { ...world, asks: [], host } };
    };
    const results = await runCases(bind({ contract: DRIVER_CONTRACT, make }).cases);
    assert.deepEqual(results.filter(({ outcome }) => outcome.kind === 'failed'), []);
  });

  it('fails a driver that starts a session with no program', async () => {
    assert.deepEqual(await failedBy('starts-without-program'), ['driver.no-program']);
  });

  it('fails a driver that starts a new conversation where one was named', async () => {
    assert.deepEqual(await failedBy('forgets-resume'), ['driver.resume']);
  });

  it('fails a driver that tells a failed turn as completed', async () => {
    assert.deepEqual(await failedBy('fails-as-completed'), ['driver.failed-turn']);
  });

  it('fails a driver that hands the host a second answer to one ask', async () => {
    assert.deepEqual(await failedBy('answers-twice'), ['driver.ask-once']);
  });

  it('fails a driver that hands the host an answer the ask does not take', async () => {
    assert.deepEqual(await failedBy('sends-misfits'), ['driver.ask-misfit']);
  });

  it('fails a driver that still answers an ask the host took back', async () => {
    assert.deepEqual(await failedBy('keeps-gone-asks'), ['driver.ask-gone']);
  });

  it('fails a driver that tells an interrupted turn as completed', async () => {
    assert.deepEqual(await failedBy('interrupts-as-completed'), ['driver.interrupt']);
  });

  it('fails a driver that never tells the program ended', async () => {
    assert.deepEqual(await failedBy('ends-silently'), ['driver.died', 'driver.stop']);
  });

  it('fails a driver whose stop is done before the program ended', async () => {
    assert.deepEqual(await failedBy('stops-early'), ['driver.stop']);
  });
});

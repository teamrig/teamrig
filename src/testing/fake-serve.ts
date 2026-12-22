import type { HookCall, HookOutcome } from '../serve/hook-route.ts';
import type { Listening, LocalListener, ServeHandler } from '../serve/listener.ts';
import type { ServePorts } from '../serve/ports.ts';
import type { ServeRecordStore } from '../serve/record.ts';

/** The port the fake listener takes when asked for any free one. */
export const FAKE_FREE_PORT = 4_100;

/** Ports a spec built, given at serve's start the way the runtime gives the real ones (`CliRuntime.serve`). */
export function givenAtStart(ports: ServePorts): () => Promise<ServePorts> {
  return () => Promise.resolve(ports);
}

/**
 * `teamrig serve`'s machine for specs: a listener that holds the handler it was given, so a spec sends it requests
 * with no socket, records in memory by path, proof and open-code asks a spec answers, and a browser that writes down
 * each URL it was asked to open. Mint hands out `minted-1`, `minted-2` and on.
 */
export class FakeServe {
  /** The handler of the service listening now, undefined when none listens. */
  handler: ServeHandler | undefined;
  /** The port the service listens on, 0 when none listens. */
  port = 0;
  /** Ports taken by another program: a listen on one rejects. */
  readonly takenPorts = new Set<number>();
  /** Record texts by path. */
  readonly records = new Map<string, string>();
  /** Every path a record was written to user-only, in order. */
  readonly privateWrites: string[] = [];
  /** The URLs the browser was asked to open, in order. */
  readonly opened: string[] = [];
  /** Whether the browser opens; false when the system has no opener. */
  browserOpens = true;
  /** What a recorded service answers a proof ask; default nothing answers. */
  answerProof: (port: number, nonce: string) => string | undefined = () => undefined;
  /** What a recorded service answers an open-code ask; default nothing answers. */
  answerOneTimeCode: (port: number, token: string) => string | undefined = () => undefined;
  /** What a hook call comes to; default it ran and printed nothing. */
  hookOutcome: HookOutcome = { kind: 'ran', stdout: '', stderr: '', exitCode: 0 };
  /** Every hook call the pool ran, in order. */
  readonly hookCalls: HookCall[] = [];
  /** The entry script each pool was built with, in order. */
  readonly hookPoolScripts: string[] = [];
  /** How many pools were closed. */
  hookPoolsClosed = 0;
  #minted = 0;

  readonly ports: ServePorts = {
    hookPool: (script) => {
      this.hookPoolScripts.push(script);
      return {
        run: (call) => {
          this.hookCalls.push(call);
          return Promise.resolve(this.hookOutcome);
        },
        close: () => {
          this.hookPoolsClosed += 1;
        },
      };
    },
    listener: this.#listener(),
    recordAt: (path) => this.#recordAt(path),
    askProof: (port, nonce) => Promise.resolve(this.answerProof(port, nonce)),
    askOneTimeCode: (port, token) => Promise.resolve(this.answerOneTimeCode(port, token)),
    openBrowser: (url) => {
      this.opened.push(url);
      return Promise.resolve(this.browserOpens);
    },
    mint: () => {
      this.#minted += 1;
      return `minted-${this.#minted}`;
    },
  };

  #listener(): LocalListener {
    return {
      listen: (port, handler) => {
        const bound = port === 0 ? FAKE_FREE_PORT : port;
        if (this.takenPorts.has(bound) || this.handler !== undefined) {
          return Promise.reject(new Error(`listen EADDRINUSE: address already in use 127.0.0.1:${bound}`));
        }
        this.handler = handler;
        this.port = bound;
        const listening: Listening = {
          port: bound,
          close: () => {
            this.handler = undefined;
            this.port = 0;
            return Promise.resolve();
          },
        };
        return Promise.resolve(listening);
      },
    };
  }

  #recordAt(path: string): ServeRecordStore {
    return {
      read: () => Promise.resolve(this.records.get(path)),
      writePrivate: (text) => {
        this.records.set(path, text);
        this.privateWrites.push(path);
        return Promise.resolve();
      },
      remove: () => Promise.resolve(this.records.delete(path)),
    };
  }
}

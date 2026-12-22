import type { BrowserOpener } from '../core/browser-opener.ts';
import type { Mint } from './credentials.ts';
import type { HookPool } from './hook-pool.ts';
import type { LocalListener } from './listener.ts';
import type { ServeRecordStore } from './record.ts';

/** What `teamrig serve` takes from the machine, as one port so the command runs in specs with no socket or browser. */
export interface ServePorts {
  /** The listen socket on 127.0.0.1. */
  readonly listener: LocalListener;
  /** The service's record at a path, written user-only from its creation (T7185, C3). */
  recordAt(path: string): ServeRecordStore;
  /** A recorded service's HMAC of a nonce, or undefined when nothing answers (T7185, C4). */
  askProof(port: number, nonce: string): Promise<string | undefined>;
  /** A fresh open code from a recorded service that proved itself, asked with its token. */
  askOneTimeCode(port: number, token: string): Promise<string | undefined>;
  /** Opens the page in the person's browser. */
  readonly openBrowser: BrowserOpener;
  /** The start's token and the nonces of its proof asks. */
  readonly mint: Mint;
  /** The threads hook calls run on, each handed the CLI's entry script (T7567); closed at the service's end. */
  hookPool(script: string): HookPool;
}

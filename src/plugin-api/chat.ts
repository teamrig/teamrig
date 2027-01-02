import { createHash } from 'node:crypto';
import type { CredentialRead, CredentialStore } from '../core/credentials.ts';
import type { Env } from '../core/home.ts';
import type { HttpClient, HttpRequest, HttpResult } from '../core/http.ts';
import type { SecretScanner } from '../core/secrets.ts';
import type { OutsideText } from '../outside-text/outside-text.ts';

/**
 * The `chat` connector kind (#2473, slice 1): a chat app the user reads on the phone. The app's connector moves text
 * and reports facts; it decides nothing. What is sent, to which app, the redaction, the first line, digests, caps and
 * every rule a reply keeps are core's (`src/chat/`), written once for every app.
 */

/** A mark on a run of a body's text, in UTF-16 code units from `start` up to `end`. */
export interface ChatMark {
  readonly kind: 'bold' | 'code' | 'link' | 'list';
  readonly start: number;
  readonly end: number;
  /** A link's target: only on a `link`. */
  readonly target?: string;
}

/**
 * What core hands a connector to send: text that reads well with no marks, and app-neutral marks on it. The connector
 * splits a body past its app's length (at a section, else between list items, else at a line, else at a space, a hard
 * cut last), moves each mark with its text, and never changes the text.
 */
export interface ChatBody {
  readonly text: string;
  readonly marks: readonly ChatMark[];
}

/**
 * What `start` found. Only a refused credential ends the connector; a missing or locked one, or an app that cannot be
 * reached, waits and is tried again.
 */
export type ChatStart =
  /**
   * `credential` is `chatCredentialDigest` of the credential the app took, so core can tell a new one and send one test
   * notice with it. Left out, there is no test notice; anything but such a digest is dropped, never stored.
   */
  | { readonly kind: 'ready'; readonly credential?: string }
  /** Another reader holds the same credential (Telegram's 409): a real alarm, the credential may have leaked. */
  | { readonly kind: 'conflict'; readonly reason: string }
  | { readonly kind: 'credential-missing'; readonly name: string }
  | { readonly kind: 'credential-locked'; readonly reason: string }
  /** The app gave no answer, or one that says nothing of the credential (a server error): not the credential's fault. */
  | { readonly kind: 'unreachable'; readonly reason: string }
  | { readonly kind: 'credential-refused'; readonly reason: string };

/**
 * What one send came to. `failed` did not reach the app: the request never left, or the app answered an error.
 * `unknown` left and got no answer (a timeout after the request was written), so it may have arrived: core reports it
 * once and never sends it again. `refused` is the app's no; `marks` is true only when the app definitely refused the
 * body's formatting, and then core sends one plain-text resend and no other.
 *
 * A body the connector split is one send. Core sends a whole body again after `retry-after` and a `refused` with
 * `marks`, so those, `refused` and `failed` are answers only while no part has arrived. Once one has, a later part that
 * fails, for any cause, makes the send `unknown`, its reason saying how many of the parts arrived. One case goes on: a
 * later part the app definitely refused did not arrive, so the connector sends that part once more with the same words
 * and no formatting, then the rest, and the send is `sent` with `unformatted`.
 */
export type ChatSend =
  /** `unformatted` is true when some of the body arrived without the formatting its marks ask for: core tells the lead. */
  | { readonly kind: 'sent'; readonly messageIds: readonly string[]; readonly unformatted?: boolean }
  | { readonly kind: 'retry-after'; readonly seconds: number }
  | { readonly kind: 'refused'; readonly reason: string; readonly marks: boolean }
  | { readonly kind: 'unknown'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** One message the user sent the app, as the app tells it. Read in slice 3; typed now for that slice. */
export interface ChatReply {
  /** The app's own ids, as text. */
  readonly chat: string;
  readonly sender: string;
  readonly message: string;
  readonly sentAt: number;
  /** What the message says, held: whoever reaches the chat wrote it. */
  readonly text: OutsideText;
  /** The app's id of the message it quotes, if any. */
  readonly quotes?: string;
  readonly edit: boolean;
  readonly forwarded: boolean;
  readonly kind: 'text' | 'photo' | 'file' | 'other';
}

/** A page of replies in the app's own order, and the cursor past them. */
export interface ChatPage {
  readonly replies: readonly ChatReply[];
  readonly cursor: string;
}

/** The port a chat connector builds. */
export interface ChatPort {
  /** Reads the credential and asks the app whether it takes it. It changes nothing in the app. */
  readonly start: () => Promise<ChatStart>;
  readonly send: (body: ChatBody) => Promise<ChatSend>;
  /** The replies past `cursor` (undefined: from now). Core wires it in slice 3. */
  readonly poll: (cursor: string | undefined) => Promise<ChatPage>;
}

/**
 * What a chat connector is handed (C2 of #2473's review): less than a tracker's. An https client held to the hosts
 * its declaration names, a credential handle that reads only its own keys, the secret scanner and the environment. No
 * program runner and no other connector's keys: a chat connector is an outbound channel, so it holds nothing more.
 */
export interface ChatDeps {
  readonly http: HttpClient;
  readonly credentials: ChatCredentials;
  readonly env: Env;
  readonly scanner: SecretScanner;
}

/** A credential store that reads only the connector's own names. */
export interface ChatCredentials {
  readonly label: string;
  /** The name of the connector's key, and the start of its others before a `.`: `teamrig-chat-<connector id>`. */
  readonly prefix: string;
  saveCommand(name: string): string;
  read(name: string): Promise<CredentialRead>;
}

/** The name of the chat connector `id`'s key; its other keys add `.` and a suffix. */
export function chatCredentialPrefix(id: string): string {
  return `teamrig-chat-${id}`;
}

/**
 * Whether `name` is one of the chat connector `id`'s own keys: the prefix, or the prefix, a `.` and more. The
 * separator is one no connector id can hold (ids are lower-case words joined by `-`), so no two connectors' key names
 * overlap.
 */
export function isChatCredentialName(id: string, name: string): boolean {
  const prefix = chatCredentialPrefix(id);
  return name === prefix || (name.startsWith(`${prefix}.`) && name.length > prefix.length + 1);
}

/** The digest's own mark: some apps' keys are 64 hex characters themselves, so bare hex is never taken for a digest. */
const DIGEST_MARK = 'sha256:';
const CREDENTIAL_DIGEST = /^sha256:[0-9a-f]{64}$/;

/**
 * The one-way sign of a credential a `ready` start carries: `sha256:` and its SHA-256 in hex. The credential itself never
 * leaves the connector. For a long random key an app issued, never a password a person chose: a short one can be guessed
 * from its digest.
 */
export function chatCredentialDigest(credential: string): string {
  return `${DIGEST_MARK}${createHash('sha256').update(credential, 'utf8').digest('hex')}`;
}

/** Whether `value` has the shape of `chatCredentialDigest`'s answer. */
export function isChatCredentialDigest(value: string): boolean {
  return CREDENTIAL_DIGEST.test(value);
}

/** The lower-case host of `url`, or undefined when it does not parse. */
function hostOf(url: string): string | undefined {
  return URL.canParse(url) ? new URL(url).hostname.toLowerCase() : undefined;
}

/** `http` held to `hosts`: a request to any other host is a failed result, sent nowhere. */
export function hostLimitedHttp(http: HttpClient, hosts: readonly string[]): HttpClient {
  const allowed = new Set(hosts.map((host) => host.toLowerCase()));
  return {
    send(request: HttpRequest): Promise<HttpResult> {
      const host = hostOf(request.url);
      if (host === undefined || !allowed.has(host)) {
        return Promise.resolve({ kind: 'failed', reason: `the chat connector may reach only ${[...allowed].join(', ')}` });
      }
      return http.send(request);
    },
  };
}

/** `store` read only by the chat connector `id`'s own names; any other name reads as failed, never looked up. */
export function ownKeyCredentials(store: CredentialStore, id: string): ChatCredentials {
  const prefix = chatCredentialPrefix(id);
  const refused = (name: string): CredentialRead => ({ kind: 'failed', reason: `${name} is not one of the chat connector ${id}'s keys (${prefix}, or ${prefix}.<name>)` });
  return {
    label: store.label,
    prefix,
    saveCommand: (name) => store.saveCommand(name),
    read: (name) => (isChatCredentialName(id, name) ? store.read(name) : Promise.resolve(refused(name))),
  };
}

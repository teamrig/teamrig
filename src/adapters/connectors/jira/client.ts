import { isRecord, isStringArray, recordField, type CredentialStore, type HttpClient, type HttpRequest, type HttpResult, type JsonRecord, type SecretScanner } from '../../../plugin-api/index.ts';
import type { JiraSignInMethod } from './config.ts';
import { CLASSIC_SAVE_WARNING, TOKEN_SCOPES } from './sign-in.ts';
import { baseUrl, credentialName, isCloudId, scopedBaseUrl, tenantInfoUrl } from './site.ts';

/**
 * Jira Cloud's REST API as the tracker calls it: each request signed in with the site's saved credential, each answer
 * read to one of three ends. A reason never holds the address or a header, and what Jira said is outside input: one
 * line of it, with any secret shape redacted.
 */

/** What a request came to: Jira's answer as parsed JSON (undefined when it sent none), no such thing, or why not. */
export type JiraAnswer = { readonly kind: 'ok'; readonly body: unknown } | { readonly kind: 'missing' } | { readonly kind: 'failed'; readonly reason: string };

/**
 * How a site is signed in to: the header every request carries and the API root it is sent to, or why there is none.
 * A classic token signs in on the site's own host, a scoped one only on Atlassian's gateway, by the site's cloud id.
 */
export type JiraSignIn = { readonly kind: 'found'; readonly header: string; readonly root: string } | { readonly kind: 'failed'; readonly reason: string };

/** Waits `ms` milliseconds. */
export type Wait = (ms: number) => Promise<void>;

/** How often a request Jira turned away for the rate limit (429) is sent again: its limits clear within seconds. */
export const RATE_LIMIT_RETRIES = 2;

/** The longest one request waits on the rate limit in all, before the run says so instead of hanging. */
export const RATE_LIMIT_MAX_WAIT_MS = 60_000;

/** The wait when Jira names none. */
const RATE_LIMIT_DEFAULT_WAIT_MS = 1_000;

/** The most a wait is stretched by chance, so sessions turned away together do not come back together. */
export const RATE_LIMIT_JITTER_MS = 250;

/** The longest piece of Jira's own words a reason quotes. */
const MAX_ERROR_TEXT = 200;

/** Runs of control characters, line ends among them: a quoted line holds none. */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]+/g;

/** The saved pair: the account's e-mail, a colon, the API token. An e-mail holds no colon, so the first one parts them. */
const PAIR = /^[^:]+:.+$/;

function failed(reason: string): { readonly kind: 'failed'; readonly reason: string } {
  return { kind: 'failed', reason };
}

/** The wait Jira asks for in its `Retry-After` header, a count of seconds. */
function retryAfterMs(header: string | undefined): number {
  return header !== undefined && /^\d{1,6}$/.test(header.trim()) ? Number(header.trim()) * 1000 : RATE_LIMIT_DEFAULT_WAIT_MS;
}

function parsed(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}

/** The first thing Jira's error body says: a line of `errorMessages`, else a field of `errors` with its message. */
function firstError(body: string): string | undefined {
  const value = parsed(body);
  if (!isRecord(value)) {
    return undefined;
  }
  const messages: unknown = value['errorMessages'];
  const [message] = isStringArray(messages) ? messages : [];
  if (message !== undefined) {
    return message;
  }
  const [field] = Object.entries(recordField(value, 'errors') ?? {});
  return field !== undefined && typeof field[1] === 'string' ? `${field[0]}: ${field[1]}` : undefined;
}

export class JiraClient {
  private readonly http: HttpClient;
  private readonly credentials: CredentialStore;
  private readonly scanner: SecretScanner;
  private readonly wait: Wait;
  private readonly jitter: () => number;
  /** The way the user picked to sign the site in (`connectors.jira.signIn`). */
  readonly method: JiraSignInMethod;
  /** One read of each site's credential a run, shared by every request to it. */
  private readonly signIns = new Map<string, Promise<JiraSignIn>>();

  /** `jitter` gives a number from 0 up to 1, as Math.random does. */
  constructor(http: HttpClient, credentials: CredentialStore, scanner: SecretScanner, wait: Wait, jitter: () => number, method: JiraSignInMethod) {
    this.http = http;
    this.credentials = credentials;
    this.scanner = scanner;
    this.wait = wait;
    this.jitter = jitter;
    this.method = method;
  }

  /** How `site` is signed in to, from its saved credential and, for a scoped token, the site's cloud id. */
  signIn(site: string): Promise<JiraSignIn> {
    const known = this.signIns.get(site);
    if (known !== undefined) {
      return known;
    }
    const read = this.readSignIn(site);
    this.signIns.set(site, read);
    return read;
  }

  get(site: string, path: string): Promise<JiraAnswer> {
    return this.call(site, (headers, root) => ({ method: 'GET', url: `${root}${path}`, headers }));
  }

  post(site: string, path: string, body: JsonRecord): Promise<JiraAnswer> {
    return this.call(site, (headers, root) => ({ method: 'POST', url: `${root}${path}`, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  }

  put(site: string, path: string, body: JsonRecord): Promise<JiraAnswer> {
    return this.call(site, (headers, root) => ({ method: 'PUT', url: `${root}${path}`, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  }

  /**
   * `path` read with no sign-in at all, as anyone on the internet could: the public-project guard asks what such a
   * reader is given. The answer comes back as it is, its status unread here and never sent twice, so a 429 or a
   * redirect is left for the guard to judge rather than retried or turned into a failure.
   */
  unsigned(site: string, path: string): Promise<HttpResult> {
    return this.http.send({ method: 'GET', url: `${baseUrl(site)}${path}`, headers: { accept: 'application/json' } });
  }

  /**
   * How the credential of `site` is saved, for a reason that asks for it: for a scoped token, the scopes to give it,
   * one by one; for a classic one, the warning first.
   */
  private saveLine(site: string): string {
    const save = `with ${this.credentials.saveCommand(credentialName(site))}`;
    return this.method === 'scoped-token'
      ? `save the account's e-mail, a colon and a scoped API token with the scopes ${TOKEN_SCOPES.join(', ')} ${save}`
      : `${CLASSIC_SAVE_WARNING}. To keep it, save the account's e-mail, a colon and its classic API token ${save}`;
  }

  private async readSignIn(site: string): Promise<JiraSignIn> {
    const name = credentialName(site);
    const read = await this.credentials.read(name);
    switch (read.kind) {
      case 'failed':
        return failed(`credential ${name} could not be read from ${this.credentials.label}: ${read.reason}`);
      case 'missing':
        return failed(`${this.credentials.label} holds no credential ${name}: ${this.saveLine(site)}`);
      case 'found': {
        if (!PAIR.test(read.secret)) {
          return failed(`credential ${name} is not an e-mail, a colon and an API token: ${this.saveLine(site)}`);
        }
        const header = `Basic ${Buffer.from(read.secret, 'utf8').toString('base64')}`;
        if (this.method === 'classic-token') {
          return { kind: 'found', header, root: baseUrl(site) };
        }
        const cloudId = await this.cloudIdOf(site);
        return cloudId.kind === 'failed' ? cloudId : { kind: 'found', header, root: scopedBaseUrl(cloudId.id) };
      }
    }
  }

  /**
   * The cloud id the site gives anyone unsigned, which names it on the gateway. Read with no sign-in, so the token
   * goes nowhere before the root it is sent to is known; a redirect or an id of any other shape is no answer.
   */
  private async cloudIdOf(site: string): Promise<{ readonly kind: 'found'; readonly id: string } | { readonly kind: 'failed'; readonly reason: string }> {
    const unread = (why: string): { readonly kind: 'failed'; readonly reason: string } =>
      failed(`the site's cloud id, which a scoped token signs in by, could not be read from its _edge/tenant_info: ${why}`);
    const result = await this.http.send({ method: 'GET', url: tenantInfoUrl(site), headers: { accept: 'application/json' } });
    if (result.kind === 'failed') {
      return unread(`Jira gave no answer: ${result.reason}`);
    }
    if (result.status !== 200) {
      return unread(result.status === 404 ? `Jira answered 404: check that ${site} is the site's name` : `Jira answered ${result.status}`);
    }
    const body = parsed(result.body);
    const id = isRecord(body) ? body['cloudId'] : undefined;
    return typeof id === 'string' && isCloudId(id) ? { kind: 'found', id } : unread('the answer holds no cloud id');
  }

  private async call(site: string, requestWith: (headers: Readonly<Record<string, string>>, root: string) => HttpRequest): Promise<JiraAnswer> {
    const signIn = await this.signIn(site);
    if (signIn.kind === 'failed') {
      return signIn;
    }
    return await this.send(site, requestWith({ authorization: signIn.header, accept: 'application/json' }, signIn.root), RATE_LIMIT_RETRIES, 0);
  }

  /** Sends `request`, again after the wait Jira asks for while it answers 429 and `retries` are left. Nothing else is sent twice. */
  private async send(site: string, request: HttpRequest, retries: number, waitedMs: number): Promise<JiraAnswer> {
    const result = await this.http.send(request);
    if (result.kind === 'failed') {
      return failed(`Jira gave no answer: ${result.reason}`);
    }
    if (result.status !== 429) {
      return this.answer(site, result.status, result.body);
    }
    const pause = retryAfterMs(result.headers['retry-after']) + Math.round(this.jitter() * RATE_LIMIT_JITTER_MS);
    if (retries === 0 || waitedMs + pause > RATE_LIMIT_MAX_WAIT_MS) {
      return failed(`Jira is limiting requests (429) and asks to wait ${Math.ceil(pause / 1000)} s more: run it again later`);
    }
    await this.wait(pause);
    return await this.send(site, request, retries - 1, waitedMs + pause);
  }

  private answer(site: string, status: number, body: string): JiraAnswer {
    if (status >= 200 && status < 300) {
      if (body.trim() === '') {
        return { kind: 'ok', body: undefined };
      }
      const value = parsed(body);
      return value === undefined ? failed(`Jira answered ${status} with text that is not JSON`) : { kind: 'ok', body: value };
    }
    if (status === 404) {
      return { kind: 'missing' };
    }
    if (status === 401) {
      return failed(
        this.method === 'scoped-token'
          ? `Jira refused the sign-in (401): the API token saved as ${credentialName(site)} may have expired, or be a classic token, which signs in only with connectors.jira.signIn classic-token; ${this.saveLine(site)}`
          : `Jira refused the sign-in (401): the API token saved as ${credentialName(site)} may have expired; ${this.saveLine(site)}`,
      );
    }
    if (status === 403 && this.method === 'scoped-token') {
      const said = firstError(body);
      return failed(`Jira answered 403: the scoped token or its account may lack a right this needs (the token's scopes: ${TOKEN_SCOPES.join(', ')})${said === undefined ? '' : `: ${this.plainLine(said)}`}`);
    }
    if (status >= 300 && status < 400) {
      return failed(`Jira answered ${status}, a redirect, which teamrig does not follow`);
    }
    const said = firstError(body);
    return failed(said === undefined ? `Jira answered ${status}` : `Jira answered ${status}: ${this.plainLine(said)}`);
  }

  /**
   * Jira's words as one plain line: control characters and line ends to spaces, any secret shape redacted, then cut
   * short. Redacted first: a cut through a secret would leave a start too short to match its shape. Any of Jira's
   * text a failure line quotes goes through it.
   */
  plainLine(text: string): string {
    const plain = this.scanner.redact(text.replace(CONTROLS, ' ').trim());
    return plain.length > MAX_ERROR_TEXT ? `${plain.slice(0, MAX_ERROR_TEXT)}...` : plain;
  }
}

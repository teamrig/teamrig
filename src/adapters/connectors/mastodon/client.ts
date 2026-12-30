import { randomUUID } from 'node:crypto';
import { isRecord, plainLine, stringField, type HttpClient, type HttpRequest, type HttpResult, type JsonRecord, type SecretScanner } from '../../../plugin-api/index.ts';
import { multipartBody, type FormPart } from './multipart.ts';

/**
 * A Mastodon server's API as the connector calls it: each request signed with the saved key, each answer read to one
 * end. A reason never holds the key or a header, and what the server said is outside input: one line of it, any secret
 * shape redacted.
 */

export type MastodonAnswer =
  | { readonly kind: 'ok'; readonly status: number; readonly body: JsonRecord }
  /** The server says no to what it was sent. */
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'key-refused'; readonly reason: string }
  | { readonly kind: 'limited'; readonly seconds: number }
  /** Nothing was done with the request: the address is no such API, or sends the request elsewhere. */
  | { readonly kind: 'not-taken'; readonly reason: string }
  /** No answer, or a server's error, which a proxy also gives for a request that got through: it may have been done. */
  | { readonly kind: 'unsure'; readonly reason: string };

/** The wait when the server names none: the docs count its limits over 5 minutes. */
export const DEFAULT_WAIT_SECONDS = 300;

/** The longest piece of the server's own words a reason quotes. */
const MAX_SAID = 200;

function parsed(text: string): JsonRecord | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The seconds until the server takes requests again, from its `Retry-After`, else the time its limit resets at. */
function waitSeconds(headers: Readonly<Record<string, string>>, now: number): number {
  const after = headers['retry-after']?.trim() ?? '';
  if (/^\d{1,6}$/.test(after)) {
    return Math.max(1, Number(after));
  }
  const reset = Date.parse(headers['x-ratelimit-reset'] ?? '');
  return Number.isNaN(reset) ? DEFAULT_WAIT_SECONDS : Math.max(1, Math.ceil((reset - now) / 1000));
}

export class MastodonClient {
  private readonly http: HttpClient;
  private readonly host: string;
  private readonly secret: string;
  private readonly scanner: SecretScanner;
  private readonly now: () => number;

  /** `secret` is the saved access token, one line of printable characters; `now` gives the time in ms since the epoch. */
  constructor(http: HttpClient, host: string, secret: string, scanner: SecretScanner, now: () => number) {
    this.http = http;
    this.host = host;
    this.secret = secret;
    this.scanner = scanner;
    this.now = now;
  }

  get(path: string): Promise<MastodonAnswer> {
    return this.send({ method: 'GET', url: this.url(path), headers: this.headers() });
  }

  /** Posts `fields` as a form, the one body the docs of the API name. */
  postForm(path: string, fields: URLSearchParams, headers: Readonly<Record<string, string>>): Promise<MastodonAnswer> {
    return this.send({ method: 'POST', url: this.url(path), headers: { ...this.headers(), ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: fields.toString() });
  }

  postMultipart(path: string, parts: readonly FormPart[]): Promise<MastodonAnswer> {
    const boundary = `teamrig-${randomUUID()}`;
    return this.send({ method: 'POST', url: this.url(path), headers: { ...this.headers(), 'content-type': `multipart/form-data; boundary=${boundary}` }, body: multipartBody(parts, boundary) });
  }

  private url(path: string): string {
    return `https://${this.host}${path}`;
  }

  private headers(): Readonly<Record<string, string>> {
    return { authorization: `Bearer ${this.secret}`, accept: 'application/json' };
  }

  private async send(request: HttpRequest): Promise<MastodonAnswer> {
    const result = await this.http.send(request);
    return result.kind === 'failed' ? { kind: 'unsure', reason: `${this.host} gave no answer: ${result.reason}` } : this.read(result);
  }

  private read({ status, headers, body }: Extract<HttpResult, { kind: 'answered' }>): MastodonAnswer {
    const reason = this.reasonOf(status, body);
    if (status >= 200 && status < 300) {
      const value = parsed(body);
      return value === undefined ? { kind: 'unsure', reason: `${this.host} answered ${String(status)} with text that is no JSON object` } : { kind: 'ok', status, body: value };
    }
    if (status === 401 || status === 403) {
      return { kind: 'key-refused', reason };
    }
    if (status === 429) {
      return { kind: 'limited', seconds: waitSeconds(headers, this.now()) };
    }
    if (status >= 500) {
      return { kind: 'unsure', reason };
    }
    if (status === 404 || status < 400) {
      return { kind: 'not-taken', reason: `${reason}: check that connectors.mastodon.instance names the server itself` };
    }
    return { kind: 'refused', reason };
  }

  /** The status, and what the server's `error` says. The key goes first, before a cut could leave a part of it. */
  private reasonOf(status: number, body: string): string {
    const answered = `${this.host} answered ${String(status)}`;
    const said = stringField(parsed(body) ?? {}, 'error');
    if (said === undefined || said.trim() === '') {
      return answered;
    }
    const plain = this.scanner.redact(plainLine(said.replaceAll(this.secret, '[the key]')));
    return `${answered}: ${plain.length > MAX_SAID ? `${plain.slice(0, MAX_SAID)}...` : plain}`;
  }
}

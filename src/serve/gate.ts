import type { ServeCredentials } from './credentials.ts';
import { HOOK_MAC_HEADER, HOOK_NONCE_HEADER, HOOK_PATH, isHookWireValue } from './hook-signing.ts';

/** The path that swaps a one-time open code for the browser's cookie and sends it on to the page. */
export const OPEN_PATH = '/open';

/** The query key `/open` carries the open code in. */
export const OPEN_CODE_KEY = 'c';

/** The path a second start asks for the service's proof at, before it trusts the service recorded in serve.json. */
export const PROOF_PATH = '/proof';

/** The query key `/proof` carries the asker's nonce in. */
export const PROOF_NONCE_KEY = 'n';

/**
 * What the gate reads of a request: no body, so a caller it refuses never makes the service hold one. A hook call's
 * MAC is over its body, so the hook route checks it, and the gate lets a hook call reach that route alone.
 */
export interface GateRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  /** The request's headers, names in lower case, each header's value joined when it came more than once. */
  readonly headers: ReadonlyMap<string, string>;
}

/** What the gate judges against: the port the service listens on and what it holds to know its callers. */
export interface GateKey {
  readonly port: number;
  readonly credentials: ServeCredentials;
}

/**
 * The gate's word on one request. `open` carries the cookie value minted for the browser, `proof` lets the challenge
 * through with no credential (its answer proves the service, it gives the asker nothing), `hook` lets a hook call
 * through to the one route that checks its MAC over the body the gate never reads, and a refusal carries an HTTP
 * status and why.
 */
export type GateVerdict =
  | { readonly kind: 'through'; readonly by: 'cookie' | 'bearer' | 'proof' | 'hook' }
  | { readonly kind: 'through'; readonly by: 'open'; readonly cookie: string }
  | { readonly kind: 'refused'; readonly status: 401 | 403; readonly reason: string };

/** The cookie a browser's value rides in, named for the port: a browser sends a `127.0.0.1` cookie to every port. */
export function cookieNameOf(port: number): string {
  return `teamrig-serve-${port}`;
}

/** The `Set-Cookie` value `/open` answers with: never to a script, never on another site's request. */
export function browserCookieOf(port: number, value: string): string {
  return `${cookieNameOf(port)}=${value}; HttpOnly; SameSite=Strict; Path=/`;
}

/**
 * Whether a request may reach the service (docs/design/serve.md, Security). It is refused when its `Host` is not this
 * machine's address at this port (a site rebound to 127.0.0.1 by its own DNS), when its `Origin` or `Sec-Fetch-Site`
 * shows another site, and when it carries no credential or a wrong one. A program sends the start's token as a bearer;
 * a browser sends the cookie `/open` minted for it, and its writes need the page's own `Origin`, since a browser sends
 * a cookie unasked. `/open` spends its one-time code here, so a replayed or late code is refused. A hook call is
 * judged apart, by {@link hookVerdictOf}.
 */
export function gateOf(request: GateRequest, key: GateKey): GateVerdict {
  const hosts = new Set([`127.0.0.1:${key.port}`, `localhost:${key.port}`]);
  const host = request.headers.get('host');
  if (host === undefined || !hosts.has(host.toLowerCase())) {
    return refused(403, 'the Host header names another address');
  }
  if (request.path === HOOK_PATH) {
    return hookVerdictOf(request);
  }
  const origin = request.headers.get('origin');
  if (origin !== undefined && !hosts.has(originHostOf(origin))) {
    return refused(403, 'the request came from another site');
  }
  const site = request.headers.get('sec-fetch-site');
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    return refused(403, 'the request came from another site');
  }
  const safe = SAFE_METHODS.has(request.method);
  if (safe && request.path === PROOF_PATH) {
    return { kind: 'through', by: 'proof' };
  }
  if (safe && request.path === OPEN_PATH) {
    const cookie = key.credentials.redeemOneTimeCode(request.query.get(OPEN_CODE_KEY));
    return cookie === undefined ? refused(401, 'the open code is unknown, spent or older than a minute') : { kind: 'through', by: 'open', cookie };
  }
  const bearer = bearerOf(request.headers.get('authorization'));
  if (bearer !== undefined) {
    return key.credentials.isToken(bearer) ? { kind: 'through', by: 'bearer' } : WRONG;
  }
  if (!safe && origin === undefined) {
    return refused(403, 'a write needs the page\'s own Origin');
  }
  return key.credentials.isCookie(cookieOf(request.headers.get('cookie'), cookieNameOf(key.port))) ? { kind: 'through', by: 'cookie' } : WRONG;
}

/**
 * A hook call, which a program and never a browser sends (tr-security's M1): a POST with no `Origin`, no
 * `Sec-Fetch-Site` but `none`, no cookie and no bearer, so no page and no holder of the service's token gets in this
 * way. Its credential is the MAC of its body under the hook key, which the gate cannot check, since it reads no body:
 * it lets through only a call carrying a nonce and a MAC of the wire's shape, and the hook route checks the MAC first.
 */
function hookVerdictOf(request: GateRequest): GateVerdict {
  const site = request.headers.get('sec-fetch-site');
  if (request.headers.has('origin') || (site !== undefined && site !== 'none') || request.headers.has('cookie')) {
    return refused(403, 'a hook call comes from a program, never a page');
  }
  if (request.headers.has('authorization')) {
    return refused(403, 'a hook call is signed with the hook key, never the token');
  }
  if (request.method !== 'POST') {
    return refused(403, 'a hook call is a POST');
  }
  const signed = isHookWireValue(request.headers.get(HOOK_NONCE_HEADER)) && isHookWireValue(request.headers.get(HOOK_MAC_HEADER));
  return signed ? { kind: 'through', by: 'hook' } : refused(401, 'a hook call needs its nonce and MAC');
}

/** The methods that never change anything, so they need no `Origin`: a link opened from the address bar sends none. */
const SAFE_METHODS = new Set(['GET', 'HEAD']);

const WRONG: GateVerdict = { kind: 'refused', status: 401, reason: 'the credential is missing or wrong' };

function refused(status: 401 | 403, reason: string): GateVerdict {
  return { kind: 'refused', status, reason };
}

/** The `host:port` an `Origin` names, empty for one that is not an http URL (`null` from a sandboxed frame). */
function originHostOf(origin: string): string {
  const match = /^http:\/\/([^/]+)$/i.exec(origin);
  return match?.[1]?.toLowerCase() ?? '';
}

function bearerOf(header: string | undefined): string | undefined {
  const match = header === undefined ? null : /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1];
}

function cookieOf(header: string | undefined, name: string): string | undefined {
  for (const pair of (header ?? '').split(';')) {
    const at = pair.indexOf('=');
    if (at > 0 && pair.slice(0, at).trim() === name) {
      return pair.slice(at + 1).trim();
    }
  }
  return undefined;
}

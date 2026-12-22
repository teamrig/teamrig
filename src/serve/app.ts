import type { ServeCredentials } from './credentials.ts';
import { browserCookieOf, gateOf, OPEN_PATH, PROOF_NONCE_KEY, PROOF_PATH } from './gate.ts';
import type { ServeHandler, ServeReply, ServeRequest } from './listener.ts';

/** Where a second start, holding the token, asks for a fresh open code for its `--open`. */
export const OPEN_CODE_PATH = '/api/open-code';

/** Every answer's headers (docs/design/serve.md, Security, Headers). */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

/** Added to every answer that is not a page: no browser or proxy keeps it. */
export const NO_STORE: Readonly<Record<string, string>> = { 'cache-control': 'no-store' };

/** A route behind the gate, by path: what it answers a request the gate let through. */
export type Route = (request: ServeRequest) => Promise<ServeReply>;

/** What the service's routes are built from. */
export interface ServeAppParts {
  readonly port: number;
  readonly credentials: ServeCredentials;
  /** The routes past the gate (`/api/read`, `/api/events`), by exact path. */
  readonly routes: ReadonlyMap<string, Route>;
  /** What answers a path past the gate that no route holds: the pages, which answer a path they do not hold with 404. */
  readonly fallback: Route;
  /** The hook route, the only one a hook call reaches (it checks the call's MAC first); none answers a hook call 404. */
  readonly hook?: Route;
}

/**
 * The service's handler: every request passes the gate first (docs/design/serve.md, Security), then `/proof` answers
 * a second start's nonce, `/open` sets the browser's cookie and sends it to the page, `/api/open-code` gives a bearer a
 * fresh open code, a hook call goes to the hook route alone, and the rest goes to its route. A refusal says why in a word or two and nothing of the register.
 */
export function serveApp(parts: ServeAppParts): ServeHandler {
  return async (request) => {
    const verdict = gateOf(request, { port: parts.port, credentials: parts.credentials });
    if (verdict.kind === 'refused') {
      return textAnswer(verdict.status, `${verdict.reason}\n`);
    }
    if (verdict.by === 'proof') {
      const nonce = request.query.get(PROOF_NONCE_KEY);
      return nonce === null || nonce === '' ? textAnswer(400, 'a nonce is needed\n') : textAnswer(200, parts.credentials.proofOf(nonce));
    }
    if (verdict.by === 'hook') {
      return parts.hook === undefined ? textAnswer(404, 'this service runs no hooks\n') : parts.hook(request);
    }
    if (verdict.by === 'open') {
      return { kind: 'answer', status: 303, headers: { ...SECURITY_HEADERS, ...NO_STORE, location: '/', 'set-cookie': browserCookieOf(parts.port, verdict.cookie) }, body: '' };
    }
    if (request.path === OPEN_CODE_PATH) {
      if (verdict.by !== 'bearer' || request.method !== 'POST') {
        return textAnswer(403, 'only a start holding the token gets an open code, by POST\n');
      }
      return jsonAnswer(200, { code: parts.credentials.issueOneTimeCode() });
    }
    if (request.path === PROOF_PATH || request.path === OPEN_PATH) {
      return textAnswer(405, 'GET only\n');
    }
    const route = parts.routes.get(request.path);
    return (route ?? parts.fallback)(request);
  };
}

/** A plain-text answer that no one stores. */
export function textAnswer(status: number, body: string): ServeReply {
  return { kind: 'answer', status, headers: { ...SECURITY_HEADERS, ...NO_STORE, 'content-type': 'text/plain; charset=utf-8' }, body };
}

/** JSON lines, one value a line as `teamrig read --json` writes them, that no one stores. */
export function jsonLinesAnswer(status: number, values: readonly unknown[]): ServeReply {
  const body = values.map((value) => `${JSON.stringify(value)}\n`).join('');
  return { kind: 'answer', status, headers: { ...SECURITY_HEADERS, ...NO_STORE, 'content-type': 'application/x-ndjson; charset=utf-8' }, body };
}

/** A JSON answer that no one stores. */
export function jsonAnswer(status: number, value: unknown): ServeReply {
  return { kind: 'answer', status, headers: { ...SECURITY_HEADERS, ...NO_STORE, 'content-type': 'application/json; charset=utf-8' }, body: `${JSON.stringify(value)}\n` };
}

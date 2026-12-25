import type { HttpClient, HttpRequest, HttpResult } from '../core/http.ts';

/**
 * What every outbound connector kind shares, a kind that only sends text out through keys of its own: the start of
 * its keys' names and the client held to its hosts. Written once, so no kind's copy of a guard falls behind.
 */

/** The connector kinds that get these narrower deps in place of ConnectorDeps. */
export const OUTBOUND_KINDS = ['chat', 'social'] as const;
export type OutboundKind = (typeof OUTBOUND_KINDS)[number];

/**
 * The start of every key name of the `kind` connector `id`. The kind is part of it, so connectors of two kinds that
 * share an id never share a key.
 */
export function outboundKeyPrefix(kind: OutboundKind, id: string): string {
  return `teamrig-${kind}-${id}`;
}

/**
 * The lower-case host of `url`, or undefined when it does not parse. A port other than the scheme's own is part of
 * it, so a listed host on another port, which may be another server, is no listed host.
 */
function hostOf(url: string): string | undefined {
  return URL.canParse(url) ? new URL(url).host.toLowerCase() : undefined;
}

/** `http` held to `hosts` for a `kind` connector: a request to any other host is a failed result, sent nowhere. */
export function httpHeldTo(kind: OutboundKind, http: HttpClient, hosts: readonly string[]): HttpClient {
  const allowed = new Set(hosts.map((host) => host.toLowerCase()));
  return {
    send(request: HttpRequest): Promise<HttpResult> {
      const host = hostOf(request.url);
      if (host === undefined || !allowed.has(host)) {
        return Promise.resolve({ kind: 'failed', reason: `the ${kind} connector may reach only ${[...allowed].join(', ')}` });
      }
      return http.send(request);
    },
  };
}

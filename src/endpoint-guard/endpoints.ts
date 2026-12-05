/**
 * The local endpoints the endpoint guard keeps agent tool calls away from (`endpointGuard.endpoints`, T813): a local
 * console or proxy that attaches a credential to every request it forwards lets any call that reaches it act with
 * that credential while holding none, and its Host or Origin checks stop browser pages only.
 */

/** One endpoint the team lists, as the guard matches it; `text` is the list item, which the refusal names. */
export type GuardedEndpoint =
  /** That port on any host: `7300`. */
  | { readonly kind: 'port'; readonly port: number; readonly text: string }
  /** That port on one host: `192.0.2.10:7302`, `[::1]:7300`. */
  | { readonly kind: 'host-port'; readonly host: string; readonly port: number; readonly text: string }
  /** A Kubernetes pod, Service or Deployment, reached by its port, a port-forward or an exec: `admin-proxy`. */
  | { readonly kind: 'resource'; readonly name: string; readonly text: string };

export const ENDPOINT_EXPECTED = 'expected a port (7300), a host and port (192.0.2.10:7302) or a Kubernetes resource name (admin-proxy)';

const MAX_PORT = 65_535;
const PORT = /^\d{1,5}$/;
/** A host name or IPv4 address, or an IPv6 address in brackets, then the port. */
const HOST_PORT = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):(\d{1,5})$/;
/** A Kubernetes name as a DNS label: lower-case letters, digits and dashes, starting and ending with a letter or digit. */
const RESOURCE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function portOf(text: string): number | undefined {
  const port = Number(text);
  return port >= 1 && port <= MAX_PORT ? port : undefined;
}

/** The endpoint a list item names, or undefined when it names none: a bare number is a port, never a resource. */
export function guardedEndpointOf(text: string): GuardedEndpoint | undefined {
  if (PORT.test(text)) {
    const port = portOf(text);
    return port === undefined ? undefined : { kind: 'port', port, text };
  }
  const hostPort = HOST_PORT.exec(text);
  if (hostPort !== null) {
    const port = portOf(hostPort[2] ?? '');
    return port === undefined ? undefined : { kind: 'host-port', host: (hostPort[1] ?? '').toLowerCase(), port, text };
  }
  return RESOURCE.test(text) ? { kind: 'resource', name: text, text } : undefined;
}

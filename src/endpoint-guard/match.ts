import type { GuardedEndpoint } from './endpoints.ts';

/** Where a text reaches a listed endpoint: the endpoint, the form that matched and the text it matched. */
export interface EndpointMatch {
  readonly endpoint: string;
  readonly form: string;
  /** The match widened to the words it sits in (`http://localhost:7300/api`), so a reader finds the spot again. */
  readonly excerpt: string;
}

/** What ends the word around a match: a space or a quote. */
const WORD_END = /[\s"'`]/;

/** How far the excerpt reaches past each side of the match, at most. */
const EXCERPT_REACH = 40;

interface Form {
  readonly name: string;
  readonly regex: RegExp;
}

/** The names of this machine's own loopback address: an endpoint on one of them is reached by any of them. */
const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '::1', '[::1]'];

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A port as a whole number: `7300` but not `73001`. */
function portPattern(port: number): string {
  return `${port}(?!\\d)`;
}

/**
 * The forms that name a port without its host: an argument (`port: 7300`, `PORT=7300`) or a flag (`--port 7300`,
 * `-Port 7300`). The host is not on the line then, so a host and port endpoint is matched by its port alone.
 */
function portArgumentForms(port: number): Form[] {
  const at = portPattern(port);
  return [
    { name: 'port argument', regex: new RegExp(`\\bport\\b["']?\\s*[:=]\\s*["']?${at}`, 'i') },
    { name: 'port flag', regex: new RegExp(`(?:^|\\s)-{1,2}port[\\s=]+["']?${at}`, 'i') },
  ];
}

/** The forms for a port on any host: `host:7300` (any host, a URL too), a loopback host then the port (`nc localhost 7300`), and the argument forms. */
function anyHostForms(port: number): Form[] {
  const at = portPattern(port);
  return [
    { name: 'host and port', regex: new RegExp(`[\\w\\]]:${at}`) },
    { name: 'host then port', regex: new RegExp(`(?:\\blocalhost|\\b127(?:\\.\\d{1,3}){1,3}|::1)\\]?["']?\\s*[,\\s]\\s*${at}`, 'i') },
    ...portArgumentForms(port),
  ];
}

/** The forms for a port on one host, which a loopback host shares with the other loopback names. */
function oneHostForms(host: string, port: number): Form[] {
  const names = LOOPBACK_NAMES.includes(host) ? LOOPBACK_NAMES : [host];
  const hosts = `(?:${names.map(escaped).join('|')})`;
  const at = portPattern(port);
  return [
    { name: 'host and port', regex: new RegExp(`(?<![\\w.-])${hosts}:${at}`, 'i') },
    { name: 'host then port', regex: new RegExp(`(?<![\\w.-])${hosts}\\]?["']?\\s*[,\\s]\\s*${at}`, 'i') },
    ...portArgumentForms(port),
  ];
}

/**
 * The forms for a Kubernetes resource: its Service name and port (`admin-proxy.ops:80`), a cluster URL
 * (`http://admin-proxy.ops.svc/`), and a kubectl line that forwards to it or runs in it. kubectl must lead the
 * command, so a note saying "port-forward the admin-proxy pod" passes.
 */
function resourceForms(name: string): Form[] {
  const resource = `(?<![\\w-])${escaped(name)}`;
  return [
    { name: 'service and port', regex: new RegExp(`${resource}(?:\\.[\\w-]+)*:\\d+`, 'i') },
    { name: 'cluster URL', regex: new RegExp(`//${escaped(name)}(?:\\.[\\w-]+)*(?=[/:?#\\s"'\`]|$)`, 'im') },
    {
      name: 'kubectl port-forward or exec',
      regex: new RegExp(`\\bkubectl\\b[^\\n;|&]*\\b(?:port-forward|exec|attach|cp|debug)\\b[^\\n;|&]*${resource}(?![\\w-])`, 'i'),
    },
  ];
}

function formsOf(endpoint: GuardedEndpoint): Form[] {
  switch (endpoint.kind) {
    case 'port':
      return anyHostForms(endpoint.port);
    case 'host-port':
      return oneHostForms(endpoint.host, endpoint.port);
    case 'resource':
      return resourceForms(endpoint.name);
  }
}

/** The first place `text` reaches one of `endpoints`, in the order they are listed, or undefined when it reaches none. */
export function endpointMatchIn(text: string, endpoints: readonly GuardedEndpoint[]): EndpointMatch | undefined {
  for (const endpoint of endpoints) {
    for (const form of formsOf(endpoint)) {
      const match = form.regex.exec(text);
      if (match !== null) {
        return { endpoint: endpoint.text, form: form.name, excerpt: wordsAround(text, match.index, match.index + match[0].length) };
      }
    }
  }
  return undefined;
}

/** The text from `start` to `end`, widened on each side to the end of the word it cuts into, at most EXCERPT_REACH further. */
function wordsAround(text: string, start: number, end: number): string {
  let from = start;
  while (from > 0 && start - from < EXCERPT_REACH && !WORD_END.test(text.charAt(from - 1))) {
    from -= 1;
  }
  let to = end;
  while (to < text.length && to - end < EXCERPT_REACH && !WORD_END.test(text.charAt(to))) {
    to += 1;
  }
  return text.slice(from, to);
}

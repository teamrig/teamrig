import { privateShapeIn } from '../core/private-shapes.ts';
import type { SecretScanner } from '../core/secrets.ts';

/**
 * The redaction a notice's free text goes through before it leaves the machine (#2473 slice 1, C3), and the check
 * after it. A notice is built from ids, statuses and counts; only a kind that needs free text (a decision's question,
 * a blocker's title, a lead's answer) carries any, and that text is redacted in this order: the secret scanner; URL
 * user info and query values; absolute paths (a user's home and any other); e-mail addresses; host names (private
 * addresses, internal names and the machine's own). URLs go before the paths and e-mails, so a `user:pass@host` is
 * cut whole, never half read as an address. What is left is checked again, and a text that still fails is not sent.
 */

/** What a redacted URL keeps of a query value: the key says what it was, the value goes. */
const QUERY_VALUE = 'redacted';

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"'`]+/gi;

/**
 * Absolute paths: a POSIX one of two parts or more (`/srv/app`, not a lone `/clear`), one from a home (`~/x`,
 * `~bob/x`), a Windows drive path and a UNC share. One that starts inside a word, a URL or a relative path is not one.
 */
const ABSOLUTE_PATHS: readonly RegExp[] = [
  /(?<![\w.:/~\\-])\/[^\s/"'`<>()[\]]+(?:\/[^\s"'`<>()[\]]*)+/g,
  /(?<![\w.:/~\\-])~[\w.-]*\/[^\s"'`<>()[\]]*/g,
  /(?<![\w])[A-Za-z]:[\\/][^\s"'`<>()[\]]*/g,
  /(?<!\S)\\\\[^\s\\]+\\[^\s"'`<>()[\]]*/g,
];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const IPV4 = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.]*\d)/g;
const IPV6 = /(?<![\w:])(?:[0-9A-Fa-f]{1,4}:){3,7}[0-9A-Fa-f]{1,4}(?![\w:])/g;
const INTERNAL_HOST = /\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:internal|intranet|corp|local|lan|home|localdomain)\b/gi;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `url` with no user info, each query value replaced and no fragment; undefined when it does not parse as http(s). */
export function cleanUrl(url: string): string | undefined {
  if (!URL.canParse(url)) {
    return undefined;
  }
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return undefined;
  }
  const keys = [...parsed.searchParams.keys()];
  const query = keys.length === 0 ? '' : `?${keys.map((key) => `${encodeURIComponent(key)}=${QUERY_VALUE}`).join('&')}`;
  return `${parsed.protocol}//${parsed.host}${parsed.pathname}${query}`;
}

/** What redaction is handed: the scanner, and the names of the machine and its peers, shown as `[host]`. */
export interface RedactDeps {
  readonly scanner: SecretScanner;
  readonly hostNames: readonly string[];
}

/** Punctuation that ends a sentence, not a path or a URL: left after the replacement. */
const TRAILING = /[.,;:!?)\]]+$/;

/** `match` replaced by `replace`, the sentence's punctuation at its end kept. */
function keepTrailing(match: string, replace: (core: string) => string): string {
  const tail = TRAILING.exec(match)?.[0] ?? '';
  return `${replace(match.slice(0, match.length - tail.length))}${tail}`;
}

/** `text` redacted in the order the module states. */
export function redactText(text: string, deps: RedactDeps): string {
  let out = deps.scanner.redact(text);
  out = out.replace(URL_IN_TEXT, (match) => keepTrailing(match, (url) => cleanUrl(url) ?? '[link]'));
  for (const pattern of ABSOLUTE_PATHS) {
    out = out.replace(pattern, (match) => keepTrailing(match, () => '[path]'));
  }
  out = out.replace(EMAIL, '[email]');
  out = out.replace(IPV4, '[host]').replace(IPV6, '[host]').replace(INTERNAL_HOST, '[host]');
  for (const name of deps.hostNames) {
    if (name.trim().length >= 2) {
      out = out.replace(new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`, 'gi'), '[host]');
    }
  }
  return out;
}

/**
 * Why `text` may not be sent even redacted, naming the shape and never the text; undefined when it is clean. The
 * same shapes the redaction cuts, read again, so a text the redaction missed is held, not sent (fail closed).
 */
export function unsafeShape(text: string, deps: RedactDeps): string | undefined {
  const secret = deps.scanner.find(text);
  if (secret !== undefined) {
    return `a secret shape (${secret.description})`;
  }
  const shape = privateShapeIn(text);
  if (shape !== undefined) {
    return `a private shape (${shape.description})`;
  }
  if (ABSOLUTE_PATHS.some((pattern) => new RegExp(pattern.source).test(text))) {
    return 'an absolute path';
  }
  for (const match of text.match(URL_IN_TEXT) ?? []) {
    const url = match.replace(TRAILING, '');
    if (cleanUrl(url) !== url) {
      return 'a URL with user info, a query value or a fragment';
    }
  }
  if (new RegExp(EMAIL.source).test(text)) {
    return 'an e-mail address';
  }
  if ([IPV4, IPV6, INTERNAL_HOST].some((pattern) => new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text))) {
    return 'a host name or address';
  }
  const name = deps.hostNames.find((each) => each.trim().length >= 2 && new RegExp(`(?<![\\w-])${escapeRegExp(each)}(?![\\w-])`, 'i').test(text));
  return name === undefined ? undefined : "the machine's host name";
}

/** A link target as it may be sent: an https URL cleaned and checked, or undefined when it may not go at all. */
export function safeLinkTarget(target: string, deps: RedactDeps): string | undefined {
  const cleaned = cleanUrl(target);
  if (cleaned === undefined || !cleaned.startsWith('https://')) {
    return undefined;
  }
  const redacted = redactText(cleaned, deps);
  return redacted === cleaned && unsafeShape(cleaned, deps) === undefined ? cleaned : undefined;
}

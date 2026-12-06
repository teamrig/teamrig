import { posix, win32 } from 'node:path';

/**
 * Path tokens of a team move (T5476 design, section 1): export writes each machine-bound path a copied file holds as
 * a named token, and import writes the new machine's path in its place, so nothing in a bundle names the old user's
 * folders. A token names a root (`kitHome`, `userHome`, `project:<name>`, `team:<name>`) and the form the file held
 * it in, so the new path is written back the same way: as the OS writes it, with forward slashes, JSON-escaped, or
 * percent-encoded as in a `file:///` URL. Pure text work; reading and writing files is the caller's.
 */

/** A named root of the old machine: a token's name and the folder it stands for. */
export interface PathRoot {
  /** `kitHome`, `userHome`, `project:<name>` or `team:<name>`. */
  readonly name: string;
  readonly path: string;
}

/** How a file held a root's path. */
export type PathForm = 'native' | 'slash' | 'json' | 'url';

const NAME_PATTERN = /^(?:kitHome|userHome|(?:project|team):[A-Za-z0-9._-]+)$/;

/** Whether `name` is a token name a bundle may carry. */
export function isTokenName(name: string): boolean {
  return NAME_PATTERN.test(name);
}

/** The token text for a root in a form, as export writes it. */
export function tokenText(name: string, form: PathForm): string {
  return form === 'native' ? `{{tr:${name}}}` : `{{tr:${name}|${form}}}`;
}

/** Every token a text holds, written by an export or already there before it. */
const TOKEN_PATTERN = /\{\{tr:([A-Za-z]+(?::[A-Za-z0-9._-]+)?)(?:\|(slash|json|url))?\}\}/g;

/**
 * A character a path can hold inside a name or before a root, so a root matches only on a path boundary: a home
 * `/u/a` never matches inside `/u/ab` or `/x/u/a`. A `file://` URL's slashes are the one prefix a root may follow,
 * which is where the `url` form stands.
 */
const BEFORE = String.raw`(?:(?<![A-Za-z0-9._~%\\/-])|(?<=file:\/\/\/?))`;
const AFTER = String.raw`(?=[\\/\s"'\x60<>|,;:()\[\]{}*?&#=]|$)`;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** The path as a form writes it, on the platform whose path it is. */
export function pathInForm(path: string, form: PathForm, platform: NodeJS.Platform): string {
  const native = (platform === 'win32' ? win32 : posix).normalize(path).replace(/[\\/]+$/, '');
  const slash = native.replaceAll('\\', '/');
  switch (form) {
    case 'native':
      return native;
    case 'slash':
      return slash;
    case 'json':
      return native.replaceAll('\\', '\\\\');
    case 'url':
      return encodeURI(slash);
  }
}

const FORMS: readonly PathForm[] = ['native', 'slash', 'json', 'url'];

interface Variant {
  readonly name: string;
  readonly form: PathForm;
  readonly text: string;
}

/** Each distinct spelling of each root, the longest first so a project inside the kit home wins over the home. */
function variantsOf(roots: readonly PathRoot[], platform: NodeJS.Platform): Variant[] {
  const seen = new Set<string>();
  const variants: Variant[] = [];
  for (const root of roots) {
    for (const form of FORMS) {
      const text = pathInForm(root.path, form, platform);
      const key = platform === 'win32' || platform === 'darwin' ? text.toLowerCase() : text;
      if (text !== '' && !seen.has(key)) {
        seen.add(key);
        variants.push({ name: root.name, form, text });
      }
    }
  }
  return variants.sort((a, b) => b.text.length - a.text.length);
}

/** What a tokenize pass changed in one text. */
export interface Tokenized {
  readonly text: string;
  /** How many paths each token name replaced. */
  readonly replaced: ReadonlyMap<string, number>;
}

/**
 * The text with each root's path replaced by its token, matched on whole-path boundaries with the platform's case
 * rule (Windows and macOS ignore case) in every form the file may hold it.
 */
export function tokenizeText(text: string, roots: readonly PathRoot[], platform: NodeJS.Platform): Tokenized {
  const variants = variantsOf(roots, platform);
  const replaced = new Map<string, number>();
  if (variants.length === 0) {
    return { text, replaced };
  }
  const flags = platform === 'win32' || platform === 'darwin' ? 'gi' : 'g';
  const pattern = new RegExp(`${BEFORE}(?:${variants.map((variant) => `(${escapeRegExp(variant.text)})`).join('|')})${AFTER}`, flags);
  const out = text.replace(pattern, (match: string, ...groups: unknown[]) => {
    const index = groups.findIndex((group, at) => at < variants.length && typeof group === 'string');
    const variant = variants[index];
    if (variant === undefined) {
      return match;
    }
    replaced.set(variant.name, (replaced.get(variant.name) ?? 0) + 1);
    return tokenText(variant.name, variant.form);
  });
  return { text: out, replaced };
}

/** A token found in a text: its name, form and 1-based line. */
export interface FoundToken {
  readonly name: string;
  readonly form: PathForm;
  readonly line: number;
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let at = text.indexOf('\n'); at !== -1 && at < index; at = text.indexOf('\n', at + 1)) {
    line += 1;
  }
  return line;
}

function formOf(suffix: string | undefined): PathForm {
  return suffix === 'slash' || suffix === 'json' || suffix === 'url' ? suffix : 'native';
}

/** Every token a text holds; an export refuses a file that held one before its own rewrite. */
export function tokensIn(text: string): FoundToken[] {
  return [...text.matchAll(TOKEN_PATTERN)].map((match) => ({ name: match[1] ?? '', form: formOf(match[2]), line: lineAt(text, match.index) }));
}

/** What a resolve pass wrote, and the token names it had no path for (left as written). */
export interface Resolved {
  readonly text: string;
  readonly unmapped: readonly string[];
}

/** The text with each token replaced by the new machine's path for its name, written in the token's form. */
export function resolveTokens(text: string, paths: ReadonlyMap<string, string>, platform: NodeJS.Platform): Resolved {
  const unmapped = new Set<string>();
  const out = text.replace(TOKEN_PATTERN, (match: string, name: string, suffix: string | undefined) => {
    const path = paths.get(name);
    if (path === undefined) {
      unmapped.add(name);
      return match;
    }
    return pathInForm(path, formOf(suffix), platform);
  });
  return { text: out, unmapped: [...unmapped].sort() };
}

/** An absolute path a text still holds, with its 1-based line. */
export interface FoundPath {
  readonly path: string;
  readonly line: number;
}

/**
 * What may stand before a UNC or POSIX path: the line's start, a space, a quote or an opening bracket, an `=`, a `,`
 * or a `>`. A path's tail after a token (`{{tr:userHome}}\\.claude`) or after another name is no path of its own.
 */
const PATH_START = String.raw`(?<=^|[\s"'\x60=(\[,>])`;

const ABSOLUTE_PATTERNS: readonly RegExp[] = [
  // A drive path, as Windows or a JSON-escaped Windows path writes it, with a name after the drive: a bare `x:\` and a
  // JSON escape after a letter and a colon (`x:\u0027`) are no paths.
  /(?<![A-Za-z0-9])[A-Za-z]:(?:\\\\|\\|\/)(?!u[0-9A-Fa-f]{4})[A-Za-z0-9._$~%{(-][^\s"'\x60<>|,;*?]*/g,
  // A UNC path with its server and share, as Windows (`\\server\share`) or JSON (`\\\\server\\share`) writes it.
  new RegExp(String.raw`${PATH_START}(?:\\{4}[A-Za-z0-9._$-]+\\{2}|\\{2}[A-Za-z0-9._$-]+\\(?!\\))[A-Za-z0-9._$-][^\s"'\x60<>|,;*?]*`, 'gm'),
  // A POSIX path of two names or more, never inside a URL or a relative path, nor a device or kernel path every
  // machine has (`/dev/null`, `/proc/...`, `/sys/...`).
  new RegExp(String.raw`${PATH_START}\/(?!\/|(?:dev|proc|sys)\/)[A-Za-z0-9._~-]+\/[A-Za-z0-9._~/-]*`, 'gm'),
];

/**
 * The absolute paths a text holds after its roots were tokenized: each is under no root, so an export lists it with
 * its line until the owner maps it to a root or drops it.
 */
export function absolutePathsIn(text: string): FoundPath[] {
  const found = ABSOLUTE_PATTERNS.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => ({ path: match[0], line: lineAt(text, match.index), at: match.index })));
  return found.sort((a, b) => a.at - b.at).map(({ path, line }) => ({ path, line }));
}

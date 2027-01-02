import { namedIn, shortSha, withoutTaskSuffix } from '../subject.ts';
import { isoDay, type SourceRead, type SourcedChange, type ThirdPartySource } from './entry.ts';

/**
 * A changelog in markdown (T3426): Keep a Changelog's `## [1.2.0] - 2024-01-02` with `### Added` sections, and
 * release-please's `## [1.2.0](compare link) (2024-01-02)` with `### Features`. One reader serves both, as the two
 * differ only in their heading's form. A heading at the first release's level or above that names no version is a
 * warning, its entries left out, so a hand-edited file is never read as part of the release above it.
 */

/** A markdown bullet's text and the kind heading it sits under, as read from release notes. */
export interface Bullet {
  readonly kind: string | undefined;
  readonly text: string;
  /** What follows `Do: ` on a line under the bullet, up to the bullet's end. */
  readonly step: string | undefined;
  readonly refs: readonly string[];
}

/**
 * Changelogs and release notes are outside text, a line of them any length, so every pattern here is linear: anchored,
 * or free to start anywhere but unable to read past the next place it could start. A heading's or a bullet's pattern
 * reads only its marks and one blank: a run of blanks after them, and what a pattern would take off at the end, is
 * trimmed in code instead.
 */
const HEADING = /^(#{1,6})[ \t]/;
const BULLET = /^ ?[-*+]\s/;
/** A release's version; its build metadata (`+build.5`) orders no release, so it is left off. */
const VERSION = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?$/;
/** release-please links each entry's commit, `([1a2b3c4](<url>))`: a ref, no part of what changed. */
const COMMIT_LINK = / ?\(\[([0-9a-f]{7,40})\]\(([^()\s]*)\)\)/g;
/** The commit a link's address ends in, its whole sha where the link's text is cut short. */
const LINKED_SHA = /\/([0-9a-f]{7,40})$/;
/** An issue or pull request link, `[#12](<url>)`, shown as its number. */
const NUMBER_LINK = /\[(#\d+)\]\([^()\s]*\)/g;
/** What starts a line under a bullet naming the step a reader must take. */
const STEP_MARK = 'Do: ';

export interface Heading {
  readonly depth: number;
  readonly text: string;
}

/** A markdown heading's depth and text, its closing run of `#` dropped as markdown does (`## C#` keeps its `#`). */
export function headingOf(line: string): Heading | undefined {
  const match = HEADING.exec(line);
  const marks = match?.[1];
  if (match === null || marks === undefined) {
    return undefined;
  }
  const text = line.slice(match[0].length).replace(/^[ \t]*/, '').trimEnd();
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') {
    end -= 1;
  }
  const closed = end < text.length && (end === 0 || text[end - 1] === ' ' || text[end - 1] === '\t');
  return { depth: marks.length, text: closed ? text.slice(0, end).trimEnd() : text };
}

/** A linked commit as every source's refs carry it: from the link's address where that holds the same commit whole. */
function linkedCommit(text: string, address: string): string {
  const sha = LINKED_SHA.exec(address)?.[1];
  return shortSha(sha !== undefined && sha.startsWith(text) ? sha : text);
}

/**
 * An entry's text and what it names. Its commit links and a closing `(T12)` leave the text for the refs, as the git
 * source reads the same commit's subject, so the two are seen to be one change.
 */
function readEntry(raw: string): Pick<Bullet, 'text' | 'refs'> {
  const commits = [...raw.matchAll(COMMIT_LINK)].map(([, text = '', address = '']) => linkedCommit(text, address));
  const text = raw.replace(COMMIT_LINK, '').replace(NUMBER_LINK, '$1').trim();
  const { taskIds, numbers } = namedIn(text);
  return { text: withoutTaskSuffix(text), refs: [...new Set(commits), ...taskIds, ...numbers] };
}

export interface ReleaseHeading {
  readonly version: string | undefined;
  readonly date: string | undefined;
}

/**
 * A release heading's version and day: `[1.2.0] - 2024-01-02`, `1.2.0 (2024-01-02)`, `[1.2.0](link) (2024-01-02)`,
 * `v1.2.0`, or `[Unreleased]` (no version). Undefined when the heading names no release.
 */
export function releaseHeadingOf(text: string): ReleaseHeading | undefined {
  const match = /^\[?([^\]\s(]+)\]?(?:\([^)]*\))?\s*(?:[-–—]\s*|\()?\s*([^)\s]*)\)?/.exec(text.trim());
  if (match === null) {
    return undefined;
  }
  const name = match[1] ?? '';
  const rest = match[2] ?? '';
  if (/^unreleased$/i.test(name)) {
    return { version: undefined, date: undefined };
  }
  const version = VERSION.exec(name);
  return version === null ? undefined : { version: version[1], date: isoDay(rest) };
}

/** Strips a heading's markdown marks: `**Features**` reads as `Features`. */
function plainHeading(text: string): string {
  return text.replace(/^\*\*(.*)\*\*$/, '$1').trim();
}

/**
 * The bullets of markdown release notes, each with the nearest heading above it as its kind; a line indented under a
 * bullet, a nested bullet too, joins its text, and from a line starting `Do: ` on, its step. Text outside a bullet (a
 * paragraph, a link reference) is no entry.
 */
export function bulletsOf(lines: readonly string[]): readonly Bullet[] {
  const bullets: { kind: string | undefined; text: string; step: string | undefined }[] = [];
  let kind: string | undefined;
  let open: { kind: string | undefined; text: string; step: string | undefined } | undefined;
  for (const line of lines) {
    const heading = headingOf(line);
    const bullet = BULLET.exec(line);
    if (heading !== undefined) {
      kind = plainHeading(heading.text);
      open = undefined;
    } else if (bullet !== null) {
      open = { kind, text: line.slice(bullet[0].length).trim(), step: undefined };
      bullets.push(open);
    } else if (open !== undefined && /^\s+\S/.test(line)) {
      const more = line.trim();
      if (open.step !== undefined) {
        open.step = `${open.step} ${more}`;
      } else if (more.startsWith(STEP_MARK)) {
        open.step = more.slice(STEP_MARK.length).trim();
      } else {
        open.text = `${open.text} ${more.replace(/^[-*+]\s+/, '')}`;
      }
    } else if (line.trim() !== '') {
      open = undefined;
    }
  }
  return bullets.map((bullet) => ({ kind: bullet.kind, step: bullet.step, ...readEntry(bullet.text) })).filter((bullet) => bullet.text !== '');
}

interface Release {
  readonly heading: ReleaseHeading;
  readonly lines: string[];
}

/**
 * Every entry of a markdown changelog. The releases' heading level is the first heading that names a release; above
 * it is the file's preamble. `packages` goes on every entry: release-please's component, empty for a single package.
 */
export function readMarkdownChangelog(text: string, origin: string, source: ThirdPartySource, packages: readonly string[] = []): SourceRead {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const warnings: string[] = [];
  const releases: Release[] = [];
  const seen = new Set<string>();
  let level: number | undefined;
  let current: Release | undefined;
  lines.forEach((line, index) => {
    const heading = headingOf(line);
    const depth = heading?.depth;
    const release = heading === undefined ? undefined : releaseHeadingOf(heading.text);
    // A release heading at any depth starts a release: release-please wrote a patch release one level deeper.
    if (heading !== undefined && depth !== undefined && (release !== undefined || (level !== undefined && depth <= level))) {
      if (release === undefined) {
        warnings.push(`${origin}:${index + 1}: the heading "${heading.text}" names no version, so its entries are left out`);
        current = undefined;
        return;
      }
      level ??= depth;
      const key = release.version ?? 'Unreleased';
      if (seen.has(key)) {
        warnings.push(`${origin}:${index + 1}: ${key} comes twice; only its first section is read`);
        current = undefined;
        return;
      }
      seen.add(key);
      current = { heading: release, lines: [] };
      releases.push(current);
      return;
    }
    current?.lines.push(line);
  });
  if (level === undefined && text.trim() !== '') {
    warnings.push(`${origin}: no heading names a release (such as "## [1.2.0] - 2024-01-02"), so nothing is read`);
  }
  const changes: SourcedChange[] = releases.flatMap((release) =>
    bulletsOf(release.lines).map((bullet) => ({ source, version: release.heading.version, date: release.heading.date, ...bullet, packages, origin })),
  );
  return { changes, warnings };
}

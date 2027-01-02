import type { ChangeAudience, ChangeEntry, ChangeKind, ChangeRead, ChangeSourceCapabilities } from '../source.ts';
import type { SourceRead, SourcedChange } from './entry.ts';
import { isAudience, isChangeKind } from './shared.ts';

/**
 * How a third-party source's changes reach the changes port (T3426). The tools' own headings and bumps say a
 * change's kind well enough to map (Keep a Changelog's Added is a feature, release-please's Bug Fixes a fix, a
 * changeset's major bump a change in behaviour); none says who it is for, so every entry keeps the default audience
 * and the source does not count as classified. An entry may say its area, kind and audience itself in a tag no reader
 * of the file sees (`<!-- change: area=open kind=action audience=all -->`); a tagged value wins.
 */

/** A file source reads its whole file and lets the core narrow by range, file and area. */
export const WHOLE_FILE_CAPABILITIES: ChangeSourceCapabilities = { byVersion: false, byDate: false, byFile: false, byArea: false, classified: false };

const KINDS: ReadonlyMap<string, ChangeKind> = new Map<string, ChangeKind>([
  ['added', 'feature'],
  ['features', 'feature'],
  ['feature', 'feature'],
  ['minor', 'feature'],
  ['changed', 'behaviour'],
  ['deprecated', 'behaviour'],
  ['removed', 'behaviour'],
  ['breaking changes', 'behaviour'],
  ['major', 'behaviour'],
  ['fixed', 'fix'],
  ['bug fixes', 'fix'],
  ['security', 'fix'],
  ['reverts', 'fix'],
  ['patch', 'fix'],
]);

/** The port's kind for a source's own heading or bump; a heading it does not know is 'other'. */
export function changeKindOf(kind: string | undefined): ChangeKind {
  // release-please marks its breaking section with a warning sign: "⚠ BREAKING CHANGES".
  const key = (kind ?? '').toLowerCase().replace(/^[^a-z]+/, '').trim();
  return KINDS.get(key) ?? 'other';
}

/** The area one package names, lower-cased; none or several name no area. */
function areaOf(packages: readonly string[]): string | undefined {
  return packages.length === 1 ? packages[0]?.toLowerCase() : undefined;
}

const TAG_OPEN = '<!--';
const TAG_CLOSE = '-->';
const TAG_NAME = 'change:';

interface FoundTag {
  readonly before: string;
  readonly body: string;
  readonly after: string;
}

/**
 * The first `<!-- change: ... -->` comment in an entry (no `>` inside it), found by index rather than one unanchored
 * pattern, as an entry is outside text of any length. The next close and the next `>` are each searched for again
 * only once passed, and no text is copied until the tag is found, so the scan stays linear.
 */
function findChangeTag(text: string): FoundTag | undefined {
  let close = -1;
  let angle = -1;
  for (let open = text.indexOf(TAG_OPEN); open !== -1; open = text.indexOf(TAG_OPEN, open + TAG_OPEN.length)) {
    let name = open + TAG_OPEN.length;
    if (close < name) {
      close = text.indexOf(TAG_CLOSE, name);
    }
    if (close === -1) {
      return undefined;
    }
    while (name < close && /\s/.test(text.charAt(name))) {
      name += 1;
    }
    if (!text.startsWith(TAG_NAME, name)) {
      continue;
    }
    const body = name + TAG_NAME.length;
    if (angle < body) {
      angle = text.indexOf('>', body);
    }
    if (angle >= close) {
      return { before: text.slice(0, open), body: text.slice(body, close), after: text.slice(close + TAG_CLOSE.length) };
    }
  }
  return undefined;
}

export interface ChangeTag {
  readonly text: string;
  readonly area: string | undefined;
  readonly kind: ChangeKind | undefined;
  readonly audience: ChangeAudience | undefined;
}

/** An entry's own tag, taken out of its text; a value it cannot read is left to the source's mapping. */
export function changeTagOf(text: string): ChangeTag {
  const found = findChangeTag(text);
  if (found === undefined) {
    return { text, area: undefined, kind: undefined, audience: undefined };
  }
  const fields = new Map(found.body.trim().split(/\s+/).map((pair): [string, string] => {
    const at = pair.indexOf('=');
    return at === -1 ? [pair, ''] : [pair.slice(0, at), pair.slice(at + 1)];
  }));
  const area = fields.get('area');
  const kind = fields.get('kind');
  const audience = fields.get('audience');
  return {
    text: `${found.before.trimEnd()} ${found.after.trimStart()}`.trim(),
    area: area !== undefined && /^[a-z0-9][a-z0-9-]*$/.test(area) ? area : undefined,
    kind: kind !== undefined && isChangeKind(kind) ? kind : undefined,
    audience: audience !== undefined && isAudience(audience) ? audience : undefined,
  };
}

/** The most of an entry's text a reader is shown; a longer one is cut, as a changelog may hold any text. */
export const ENTRY_TEXT_MAX_CHARS = 500;

/** An entry's text, cut with an ellipsis past the cap, never through a character two units long. The core escapes it for the terminal. */
export function cappedText(text: string): string {
  if (text.length <= ENTRY_TEXT_MAX_CHARS) {
    return text;
  }
  const last = ENTRY_TEXT_MAX_CHARS - 2;
  const end = (text.codePointAt(last) ?? 0) > 0xffff ? last : last + 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

/** The scope release-please writes in bold before an entry (`**api:** paginate the list`). */
const BOLD_SCOPE = /^\*\*([\w./@-]+):\*\*\s+/;

/**
 * One change as the port's entry. Its area is its tag's, else its one package, else its bold scope, which then leaves
 * the text. Its `Do: ` step is the action when its tag calls it one, else part of the text it stood under. It refers
 * to the commits, tasks and numbers it names, so the core sees the change another source names too; to its file when
 * it names none.
 */
export function toChangeEntry(change: SourcedChange, files: readonly string[] = []): ChangeEntry {
  const tag = changeTagOf(change.text);
  const kind = tag.kind ?? changeKindOf(change.kind);
  const named = tag.area ?? areaOf(change.packages);
  const scope = named === undefined ? BOLD_SCOPE.exec(tag.text) : null;
  const text = scope === null ? tag.text : tag.text.slice(scope[0].length);
  const isAction = kind === 'action';
  return {
    source: change.source,
    version: change.version,
    at: change.date,
    area: named ?? scope?.[1]?.toLowerCase() ?? 'general',
    kind,
    audience: tag.audience ?? 'lead',
    text: cappedText(isAction || change.step === undefined ? text : `${text} Do: ${change.step}`),
    action: isAction && change.step !== undefined ? cappedText(change.step) : undefined,
    files,
    refs: change.refs.length === 0 ? [change.origin] : change.refs,
  };
}

/**
 * The port's answer for a source's read, each part it could not read a warning beside its entries. A source that found
 * no change but could not read some part fails with those parts named, so a broken changelog is never shown as an empty one.
 */
export function changeReadOf(read: SourceRead, filesOf: (change: SourcedChange) => readonly string[] = () => []): ChangeRead {
  if (read.changes.length === 0 && read.warnings.length > 0) {
    return { kind: 'failed', error: read.warnings.join('; ') };
  }
  return { kind: 'read', entries: read.changes.map((change) => toChangeEntry(change, filesOf(change))), warnings: read.warnings };
}

/** The reads of several files as one, warnings kept in file order. */
export function joinReads(reads: readonly SourceRead[]): SourceRead {
  return { changes: reads.flatMap((read) => read.changes), warnings: reads.flatMap((read) => read.warnings) };
}
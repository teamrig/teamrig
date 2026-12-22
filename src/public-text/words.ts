import { PRIVATE_SHAPES } from '../core/private-shapes.ts';
import { insideWordsOf, type SessionWords } from '../issues/voice.ts';

/**
 * The one list of what text bound for a public place may not hold (#3599): the owner's own words (`publicText.words`),
 * the team's session ids and names as a post could name them (issues/voice.ts `insideWordsOf`), task ids, and the
 * private shapes (core/private-shapes.ts). The public-text check on raw gh calls and teamrig's own post check read it,
 * so the owner keeps one list. A hit names its kind and where it is, never the word, so a check's output never
 * repeats what it keeps out.
 */

/** What kind of private text a hit is: `owner word`, `session name`, `task id`, or a private shape's id, such as `home-path`. */
export type PublicTextKind = string;

/** One private match: its kind, and its line and column in the text, each from 1. */
export interface PublicTextHit {
  readonly kind: PublicTextKind;
  readonly line: number;
  readonly column: number;
}

/** The owner's settings the list reads (`publicText`). */
export interface PublicTextWordsConfig {
  /** Words or phrases no public text may hold, matched as whole words, any case. */
  readonly words: readonly string[];
  /** Exact texts a hit may be and still pass, any case: a project name the host shows anyway. */
  readonly allow: readonly string[];
}

/** The list a check reads. */
export interface PublicWords {
  readonly sessions: ReadonlySet<string>;
  readonly owner: readonly string[];
  readonly allow: ReadonlySet<string>;
}

/** A task id such as T900012, as issues/posted.ts reads one, for every match. */
const TASK_ID = /\bT\d+\b/gu;

/** The characters a word is made of, so a whole-word match never starts or ends inside a longer word. */
const WORD_CHAR = '[\\p{L}\\p{N}_]';

/** The list for a team: its sessions (less those `repos` shows anyway) and the owner's settings. */
export function publicWordsOf(sessions: readonly SessionWords[], repos: readonly string[], config: PublicTextWordsConfig): PublicWords {
  return {
    sessions: insideWordsOf(sessions, repos),
    owner: config.words.map((word) => word.trim()).filter((word) => word !== ''),
    allow: new Set(config.allow.map((entry) => entry.toLowerCase())),
  };
}

/** A pattern matching `phrase` as whole words, any case, its spaces matching any run of white space. */
function wholeWords(phrase: string): RegExp {
  const body = phrase
    .split(/\s+/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('\\s+');
  return new RegExp(`(?<!${WORD_CHAR})${body}(?!${WORD_CHAR})`, 'giu');
}

/** A session word as a token: letters, digits, `-` and `_` (issues/voice.ts reads tokens the same way). */
const TOKEN = /[A-Za-z0-9_-]+/gu;

/** A match before its place is known: where it starts in the text, and what it matched. */
interface Match {
  readonly kind: PublicTextKind;
  readonly index: number;
  readonly text: string;
}

/**
 * Each match with its line and column, for `matches` in the order they appear. The text is walked once for all of
 * them, so the cost grows with the text, never with matches times text: the check runs inside a guard's time limit.
 */
function placed(text: string, matches: readonly Match[]): PublicTextHit[] {
  let line = 1;
  let lineStart = 0;
  let lineEnd = text.indexOf('\n');
  return matches.map(({ kind, index }) => {
    while (lineEnd !== -1 && lineEnd < index) {
      line += 1;
      lineStart = lineEnd + 1;
      lineEnd = text.indexOf('\n', lineStart);
    }
    return { kind, line, column: index - lineStart + 1 };
  });
}

/** Every private match in `text`, in the order they appear, less those `allow` names. */
export function publicTextHits(text: string, words: PublicWords): PublicTextHit[] {
  const found: Match[] = [];
  for (const word of words.owner) {
    for (const match of text.matchAll(wholeWords(word))) {
      found.push({ kind: 'owner word', index: match.index, text: match[0] });
    }
  }
  for (const match of text.matchAll(TOKEN)) {
    if (words.sessions.has(match[0].toLowerCase())) {
      found.push({ kind: 'session name', index: match.index, text: match[0] });
    }
  }
  for (const match of text.matchAll(TASK_ID)) {
    found.push({ kind: 'task id', index: match.index, text: match[0] });
  }
  for (const shape of PRIVATE_SHAPES) {
    for (const match of text.matchAll(new RegExp(shape.pattern))) {
      if (match[0] !== '' && shape.isAllowed?.(match) !== true) {
        found.push({ kind: shape.id, index: match.index, text: match[0] });
      }
    }
  }
  return placed(
    text,
    found.filter((hit) => !words.allow.has(hit.text.toLowerCase())).sort((a, b) => a.index - b.index),
  );
}

/** A hit as a check shows it: its kind and place, never the matched text. */
export function hitLabel(hit: PublicTextHit): string {
  return `${hit.kind} at ${hit.line}:${hit.column}`;
}

/** How many hits a warning names for one piece of text; `teamrig public-text check` lists every one. */
const HITS_LISTED = 10;

/** The hits of one piece of text as a warning lists them: the first few, then how many more there are. */
export function hitList(hits: readonly PublicTextHit[]): string {
  const listed = hits.slice(0, HITS_LISTED).map(hitLabel).join(', ');
  return hits.length <= HITS_LISTED ? listed : `${listed}, and ${hits.length - HITS_LISTED} more`;
}

/**
 * Why `text` may not be posted as `subject` for an owner word, or undefined when it holds none: teamrig's own post
 * check reads the owner's words from the same list as the public-text check (#3599). Session names, task ids and
 * private shapes keep their own refusals there (issues/voice.ts, issues/write.ts `postRefusal`).
 */
export function ownerWordRefusal(subject: string, text: string, words: PublicWords): string | undefined {
  const hit = publicTextHits(text, { sessions: new Set(), owner: words.owner, allow: words.allow }).find((each) => each.kind === 'owner word');
  return hit === undefined ? undefined : `${subject} holds one of the owner's private words (publicText.words, ${hitLabel(hit)}): reword it, as a post may be read by anyone`;
}

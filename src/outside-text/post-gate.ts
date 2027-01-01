import type { SecretScanner } from '../core/secrets.ts';
import { labelRefusal, lengthRefusal } from '../issues/post-refusal.ts';
import { privateRefusal, taskIdRefusal } from '../issues/posted.ts';
import { bodyVoiceRefusal, roleNote, voiceRefusal } from '../issues/voice.ts';
import { ownerWordRefusal, type PublicWords } from '../public-text/words.ts';
import { rewritten } from './gateway.ts';
import type { OutsideText } from './outside-text.ts';
import { checkedPostText, openPostText, type PostText } from './post-text.ts';
import { hasUnseenCharacters } from './unseen.ts';

/**
 * The one check of everything a team posts, whichever command, sync or tool writes it: what comes out is the only text
 * a connector takes. It stands apart from `gateway.ts`, which a guard loads at its start and which so loads no check of
 * a post.
 */

/**
 * What a text is posted as, which decides what it may say. `comment`: a part of a conversation. `issue`: the title or
 * the body of an issue. `note`: the body of a pull request, whose commits and test names carry task ids already.
 * `subject`: a commit's or a pull request's title. `label`: a label's name. `label-description`: the line describing a
 * label, which may be empty.
 */
export type PostKind = 'comment' | 'issue' | 'note' | 'subject' | 'label' | 'label-description';

export interface Post {
  /** What a refusal calls the text: the flag or the file that gave it. */
  readonly subject: string;
  readonly kind: PostKind;
  readonly text: string;
}

/** What the gate knows of the team. */
export interface PostChecks {
  readonly scanner: SecretScanner;
  /** The session ids and names no post may name (issues/voice.ts `insideWordsOf`). */
  readonly sessions: ReadonlySet<string>;
  /** The owner's own list (`publicText`). */
  readonly owner: PublicWords;
  /** The links, repositories and packages of outside texts held back from the team, as an offer names them. */
  readonly withheld: ReadonlySet<string>;
}

export type Gated =
  /** `notes` are for the writer to weigh: nothing in them stops the post. */
  | { readonly kind: 'post'; readonly text: PostText; readonly notes: readonly string[] }
  | { readonly kind: 'refused'; readonly reason: string };

export type PostGate = (post: Post) => Gated;

/** Why a text may not be posted as `subject`, or undefined when this rule has nothing against it. */
type Rule = (subject: string, text: string, checks: PostChecks) => string | undefined;

const isPrivate: Rule = (subject, text, { scanner }) => privateRefusal(subject, text, scanner);
const inConversation: Rule = (subject, text, { sessions }) => voiceRefusal(subject, text, sessions);
const inBody: Rule = (subject, text, { sessions }) => bodyVoiceRefusal(subject, text, sessions);
const ownerWord: Rule = (subject, text, { owner }) => ownerWordRefusal(subject, text, owner);
const label: Rule = (_subject, text) => labelRefusal(text);

const unseen: Rule = (subject, text) =>
  hasUnseenCharacters(text) ? `${subject} holds characters that are not drawn, or that reorder the ones that are: take them out, as nobody reading the post would see them` : undefined;

/** The left-to-right, right-to-left and Arabic letter marks: each sets the direction of the characters beside it. */
const DIRECTION_MARK = `[${String.fromCodePoint(0x200e, 0x200f, 0x061c)}]`;
/** One such mark by itself: a run of them can carry hidden data. */
const LONE_MARK = new RegExp(`(?<!${DIRECTION_MARK})${DIRECTION_MARK}(?!${DIRECTION_MARK})`, 'gu');
const ANY_MARK = new RegExp(DIRECTION_MARK, 'gu');
/**
 * The most direction marks one post may hold. Marks that each stand in their place still carry data by where they are and
 * which they are, so their number bounds it: this many leave room for right-to-left prose and little for anything else.
 */
export const MAX_DIRECTION_MARKS = 20;

const SIGN = '[\\p{N}\\p{P}\\p{S}]';
const LETTER_OR_DIGIT = '[\\p{L}\\p{N}]';
const BETWEEN_LETTERS = `(?<=${LETTER_OR_DIGIT})${DIRECTION_MARK}${LETTER_OR_DIGIT}`;
/**
 * A lone mark where an editor of right-to-left text puts one: beside a number or a sign, and not between two letters or
 * digits. One after each letter would be as lone, and together they can carry hidden data.
 */
const PLACED_MARK = new RegExp(`(?!${BETWEEN_LETTERS})(?:(?<=${SIGN})${LONE_MARK.source}|${LONE_MARK.source}(?=${SIGN}))`, 'gu');

/** `unseen`, but for a direction mark in its place: it is read as a space, so a joiner or a selector beside one is still told. */
const unseenBesideMarks: Rule = (subject, text, checks) => unseen(subject, text.replace(PLACED_MARK, ' '), checks);

const tooManyMarks: Rule = (subject, text) => {
  const marks = text.match(ANY_MARK)?.length ?? 0;
  return marks > MAX_DIRECTION_MARKS
    ? `${subject} holds ${marks} direction marks (U+200E, U+200F or U+061C), over the ${MAX_DIRECTION_MARKS} a post may hold: take out the ones it reads the same without`
    : undefined;
};

const withheld: Rule = (subject, text, checks) =>
  namesOneOf(text, checks.withheld) ? `${subject} names a link or a package of an outside text that is held back: leave it out until a maintainer has cleared that text` : undefined;

/** Each kind's rules, in the order their refusals are given: the first one met is the one told. */
const RULES: Readonly<Record<PostKind, readonly Rule[]>> = {
  comment: [lengthRefusal, isPrivate, taskIdRefusal, inConversation, ownerWord, unseenBesideMarks, tooManyMarks, withheld],
  issue: [lengthRefusal, isPrivate, taskIdRefusal, inBody, ownerWord, unseenBesideMarks, tooManyMarks, withheld],
  note: [lengthRefusal, isPrivate, inBody, ownerWord, unseenBesideMarks, tooManyMarks, withheld],
  subject: [isPrivate, unseenBesideMarks, tooManyMarks],
  // The rule of label names quotes the name as it is, so a name with an unseen character is told by the other rule.
  label: [unseen, label],
  'label-description': [unseen],
};

/**
 * The kinds whose byte order mark stays, and so is refused, as is a direction mark: a label is added by the name it was
 * asked for, so one made without the mark would be another label.
 */
const KEPT_WHOLE: ReadonlySet<PostKind> = new Set<PostKind>(['label', 'label-description']);

/** The kinds that describe the product, so a role phrase in one is told to its writer and not refused. */
const NOTED: ReadonlySet<PostKind> = new Set<PostKind>(['issue', 'note']);

export function postGate(checks: PostChecks): PostGate {
  return ({ subject, kind, text: written }) => {
    const text = KEPT_WHOLE.has(kind) ? written : withoutByteOrderMark(written);
    // A mark inside a name or a secret's shape would keep a rule from seeing it, so each rule reads the text without them too.
    const unmarked = text.replace(LONE_MARK, '');
    for (const rule of RULES[kind]) {
      const reason = rule(subject, text, checks) ?? rule(subject, unmarked, checks);
      if (reason !== undefined) {
        return { kind: 'refused', reason };
      }
    }
    const note = NOTED.has(kind) ? roleNote(subject, text) : undefined;
    return { kind: 'post', text: checkedPostText(text), notes: note === undefined ? [] : [note] };
  };
}

/**
 * `held` with `addition`, a checked paragraph of ours, after it: the one post whose whole is not checked, as the rest is
 * its author's, posted already. Only to write it back where it was read.
 */
export function rewrittenPost(held: OutsideText, addition: PostText): PostText {
  return rewritten(held, openPostText(addition), checkedPostText);
}

const BYTE_ORDER_MARK = 0xfeff;

/** `text` less the mark some editors put at the start of a file, which is no part of what was written. */
function withoutByteOrderMark(text: string): string {
  return text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
}

/** A character a name goes on with, so `host/owner/name` is not found in `host/owner/names`. */
const NAME_CHAR = /[\p{L}\p{N}_-]/u;

/** Whether `text` holds one of `names` as a whole name, any case. */
function namesOneOf(text: string, names: ReadonlySet<string>): boolean {
  const searched = text.toLowerCase();
  return [...names].some((name) => name !== '' && holdsName(searched, name.toLowerCase()));
}

function holdsName(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
    if (!NAME_CHAR.test(text.charAt(at - 1)) && !NAME_CHAR.test(text.charAt(at + name.length))) {
      return true;
    }
  }
  return false;
}

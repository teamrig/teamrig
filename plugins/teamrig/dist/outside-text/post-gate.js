import { labelRefusal, lengthRefusal } from "../issues/post-refusal.js";
import { privateRefusal, taskIdRefusal } from "../issues/posted.js";
import { bodyVoiceRefusal, roleNote, voiceRefusal } from "../issues/voice.js";
import { ownerWordRefusal } from "../public-text/words.js";
import { rewritten } from "./gateway.js";
import { checkedPostText, openPostText } from "./post-text.js";
import { hasUnseenCharacters } from "./unseen.js";
const isPrivate = (subject, text, { scanner }) => privateRefusal(subject, text, scanner);
const inConversation = (subject, text, { sessions }) => voiceRefusal(subject, text, sessions);
const inBody = (subject, text, { sessions }) => bodyVoiceRefusal(subject, text, sessions);
const ownerWord = (subject, text, { owner }) => ownerWordRefusal(subject, text, owner);
const label = (_subject, text) => labelRefusal(text);
const unseen = (subject, text) => hasUnseenCharacters(text) ? `${subject} holds characters that are not drawn, or that reorder the ones that are: take them out, as nobody reading the post would see them` : undefined;
/** The left-to-right, right-to-left and Arabic letter marks: each sets the direction of the characters beside it. */
const DIRECTION_MARK = `[${String.fromCodePoint(0x200e, 0x200f, 0x061c)}]`;
/** One such mark by itself: a run of them can carry hidden data. */
const LONE_MARK = new RegExp(`(?<!${DIRECTION_MARK})${DIRECTION_MARK}(?!${DIRECTION_MARK})`, 'gu');
const SIGN = '[\\p{N}\\p{P}\\p{S}]';
const LETTER_OR_DIGIT = '[\\p{L}\\p{N}]';
const BETWEEN_LETTERS = `(?<=${LETTER_OR_DIGIT})${DIRECTION_MARK}${LETTER_OR_DIGIT}`;
/**
 * A lone mark where an editor of right-to-left text puts one: beside a number or a sign, and not between two letters or
 * digits. One after each letter would be as lone, and together they can carry hidden data.
 */
const PLACED_MARK = new RegExp(`(?!${BETWEEN_LETTERS})(?:(?<=${SIGN})${LONE_MARK.source}|${LONE_MARK.source}(?=${SIGN}))`, 'gu');
/** `unseen`, but for a direction mark in its place: it is read as a space, so a joiner or a selector beside one is still told. */
const unseenBesideMarks = (subject, text, checks) => unseen(subject, text.replace(PLACED_MARK, ' '), checks);
const withheld = (subject, text, checks) => namesOneOf(text, checks.withheld) ? `${subject} names a link or a package of an outside text that is held back: leave it out until a maintainer has cleared that text` : undefined;
/** Each kind's rules, in the order their refusals are given: the first one met is the one told. */
const RULES = {
    comment: [lengthRefusal, isPrivate, taskIdRefusal, inConversation, ownerWord, unseenBesideMarks, withheld],
    issue: [lengthRefusal, isPrivate, taskIdRefusal, inBody, ownerWord, unseenBesideMarks, withheld],
    note: [lengthRefusal, isPrivate, inBody, ownerWord, unseenBesideMarks, withheld],
    subject: [isPrivate, unseenBesideMarks],
    // The rule of label names quotes the name as it is, so a name with an unseen character is told by the other rule.
    label: [unseen, label],
    'label-description': [unseen],
};
/**
 * The kinds whose byte order mark stays, and so is refused, as is a direction mark: a label is added by the name it was
 * asked for, so one made without the mark would be another label.
 */
const KEPT_WHOLE = new Set(['label', 'label-description']);
/** The kinds that describe the product, so a role phrase in one is told to its writer and not refused. */
const NOTED = new Set(['issue', 'note']);
export function postGate(checks) {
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
export function rewrittenPost(held, addition) {
    return rewritten(held, openPostText(addition), checkedPostText);
}
const BYTE_ORDER_MARK = 0xfeff;
/** `text` less the mark some editors put at the start of a file, which is no part of what was written. */
function withoutByteOrderMark(text) {
    return text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
}
/** A character a name goes on with, so `host/owner/name` is not found in `host/owner/names`. */
const NAME_CHAR = /[\p{L}\p{N}_-]/u;
/** Whether `text` holds one of `names` as a whole name, any case. */
function namesOneOf(text, names) {
    const searched = text.toLowerCase();
    return [...names].some((name) => name !== '' && holdsName(searched, name.toLowerCase()));
}
function holdsName(text, name) {
    for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
        if (!NAME_CHAR.test(text.charAt(at - 1)) && !NAME_CHAR.test(text.charAt(at + name.length))) {
            return true;
        }
    }
    return false;
}

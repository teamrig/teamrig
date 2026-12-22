import { PRIVATE_SHAPES } from "../core/private-shapes.js";
import { insideWordsOf } from "../issues/voice.js";
/** A task id such as T900012, as issues/posted.ts reads one, for every match. */
const TASK_ID = /\bT\d+\b/gu;
/** The characters a word is made of, so a whole-word match never starts or ends inside a longer word. */
const WORD_CHAR = '[\\p{L}\\p{N}_]';
/** The list for a team: its sessions (less those `repos` shows anyway) and the owner's settings. */
export function publicWordsOf(sessions, repos, config) {
    return {
        sessions: insideWordsOf(sessions, repos),
        owner: config.words.map((word) => word.trim()).filter((word) => word !== ''),
        allow: new Set(config.allow.map((entry) => entry.toLowerCase())),
    };
}
/** A pattern matching `phrase` as whole words, any case, its spaces matching any run of white space. */
function wholeWords(phrase) {
    const body = phrase
        .split(/\s+/u)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
        .join('\\s+');
    return new RegExp(`(?<!${WORD_CHAR})${body}(?!${WORD_CHAR})`, 'giu');
}
/** A session word as a token: letters, digits, `-` and `_` (issues/voice.ts reads tokens the same way). */
const TOKEN = /[A-Za-z0-9_-]+/gu;
/**
 * Each match with its line and column, for `matches` in the order they appear. The text is walked once for all of
 * them, so the cost grows with the text, never with matches times text: the check runs inside a guard's time limit.
 */
function placed(text, matches) {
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
export function publicTextHits(text, words) {
    const found = [];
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
    return placed(text, found.filter((hit) => !words.allow.has(hit.text.toLowerCase())).sort((a, b) => a.index - b.index));
}
/** A hit as a check shows it: its kind and place, never the matched text. */
export function hitLabel(hit) {
    return `${hit.kind} at ${hit.line}:${hit.column}`;
}
/** How many hits a warning names for one piece of text; `teamrig public-text check` lists every one. */
const HITS_LISTED = 10;
/** The hits of one piece of text as a warning lists them: the first few, then how many more there are. */
export function hitList(hits) {
    const listed = hits.slice(0, HITS_LISTED).map(hitLabel).join(', ');
    return hits.length <= HITS_LISTED ? listed : `${listed}, and ${hits.length - HITS_LISTED} more`;
}
/**
 * Why `text` may not be posted as `subject` for an owner word, or undefined when it holds none: teamrig's own post
 * check reads the owner's words from the same list as the public-text check (#3599). Session names, task ids and
 * private shapes keep their own refusals there (issues/voice.ts, issues/write.ts `postRefusal`).
 */
export function ownerWordRefusal(subject, text, words) {
    const hit = publicTextHits(text, { sessions: new Set(), owner: words.owner, allow: words.allow }).find((each) => each.kind === 'owner word');
    return hit === undefined ? undefined : `${subject} holds one of the owner's private words (publicText.words, ${hitLabel(hit)}): reword it, as a post may be read by anyone`;
}

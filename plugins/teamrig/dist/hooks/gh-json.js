import { apiFlagOf, ghGroupKind } from "./gh-writes.js";
/**
 * Whether the output of a gh call may be JSON, told from its words alone (T7901). Read as JSON, an outsider's words
 * raise no flag, so only a call that prints values gh or jq wrote as JSON is one: a call this cannot read, and one that
 * may print an outsider's text or file as it is, prints text.
 */
/** The flags that shape the output, by what each asks for. */
const JQ_FLAGS = new Set(['--jq', '-q']);
const TEMPLATE_FLAGS = new Set(['--template', '-t']);
const HEADER_FLAGS = new Set(['--header', '-H']);
/** A word of short flags with one that shapes the output among them, such as `-cq`: which of them has the value is not read. */
const SHAPES_IN_CLUSTER = /[qtH]/u;
/** Asks for another form of the answer, which may be a file as an outsider wrote it. */
const ACCEPT_HEADER = /^\s*accept\s*:/iu;
/** An endpoint written as a URL, which `gh api` reads from any site. */
const FULL_URL = /^[a-z][a-z0-9+.-]*:\/\//iu;
const JQ_STRING = /"(?:[^"\\]|\\.)*"/gsu;
/** An innermost object or array, and an innermost group: once each inner one is a mark, the outer one is innermost. */
const JQ_CONSTRUCTOR = /\{[^[\](){}]*\}|\[[^[\](){}]*\]/gu;
const JQ_GROUP = /\([^[\](){}]*\)/gu;
/** Marks for a string, an object or array, and a group: no jq expression holds them outside a string. */
const STRING_MARK = '\u00b6';
const CONSTRUCTOR_MARK = '\u00a7';
const GROUP_MARK = '\u00a4';
const ENDS_IN_JSON = new RegExp(`(?:^|\\|)\\s*(?:${CONSTRUCTOR_MARK}|@json|tojson)\\s*$`, 'u');
/** `expression` with each string, object, array and group as one mark, so a pipe left in it is a top-level one. */
function skeletonOf(expression) {
    let skeleton = expression.replace(JQ_STRING, STRING_MARK);
    // A comment may hold a bracket or a pipe that is none.
    if (skeleton.includes('#')) {
        return skeleton;
    }
    for (let before = ''; before !== skeleton;) {
        before = skeleton;
        skeleton = before.replace(JQ_CONSTRUCTOR, CONSTRUCTOR_MARK).replace(JQ_GROUP, GROUP_MARK);
    }
    return skeleton;
}
/**
 * Whether every value the jq `expression` prints is JSON: its last top-level stage is one whole object or array, `@json` or
 * `tojson`. gh prints a string as its bare words, so a brace elsewhere tells nothing (`.body + "{"`, `{a: .body} | .a`).
 */
function printsJson(expression) {
    // A string that holds an expression of its own is not read.
    if (expression.includes('\\(')) {
        return false;
    }
    const skeleton = skeletonOf(expression);
    return !/["#[\](){}]/u.test(skeleton) && ENDS_IN_JSON.test(skeleton);
}
/** Whether the gh call of `words` (after `gh`) may print JSON: when unsure it does not, so its output is read as text. */
export function mayPrintJson(words) {
    const [group = '', ...rest] = words;
    if (ghGroupKind(group) !== 'gh') {
        return false;
    }
    const api = group === 'api';
    let json = api;
    for (let index = 0; index < rest.length; index += 1) {
        const word = rest[index] ?? '';
        if (word === '--') {
            break;
        }
        if (!word.startsWith('-')) {
            if (api && FULL_URL.test(word)) {
                return false;
            }
            continue;
        }
        const flag = apiFlagOf(word);
        if (TEMPLATE_FLAGS.has(flag.name)) {
            return false;
        }
        if (JQ_FLAGS.has(flag.name) || HEADER_FLAGS.has(flag.name)) {
            const value = flag.value ?? rest[index + 1] ?? '';
            index += flag.value === undefined ? 1 : 0;
            if (JQ_FLAGS.has(flag.name) ? !printsJson(value) : ACCEPT_HEADER.test(value)) {
                return false;
            }
        }
        else if (flag.name === '--json') {
            json = true;
        }
        else if (!word.startsWith('--') && SHAPES_IN_CLUSTER.test(flag.value ?? '') && !api) {
            return false;
        }
    }
    return json;
}

import { isRecord } from "../core/guards.js";
import { isPlaceholderValue } from "../core/secret-shapes.js";
/** Where a field name or id splits into parts: at `-`, `_`, `.` or brackets (`user[password]`, `login-pwd`). */
const NAME_SEPARATOR = /[-_.[\]]+/;
/**
 * Where a part splits into the words of a camelCase name, as JavaScript form code names its fields: a lower-case
 * letter before an upper-case one (`newPassword`, `userPwd`), or an upper-case run before a capitalised word
 * (`URLPassword`).
 */
const CAMEL_BREAK = /(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/;
/**
 * A part of a name that marks a password input: `password`, `passwd`, `pwd`, `passcode` or `passphrase`, matched whole,
 * so `passenger` or `compass` pass. Wider words (`pass`, `secret`, `otp`) name settings and checks as often as fields,
 * and every place a found value appears is cut, so they mark a field only with its type `password`.
 */
const PASSWORD_PART = /^(?:pass(?:word|wd|code|phrase)|pwd)$/i;
/**
 * True when a part of the field name or id `name` marks a password input: a part between separators, or one camelCase
 * word of it or two in a row, since the password word may itself be written in camelCase (`passWord`, `newPassCode`).
 */
function isPasswordName(name) {
    return name.split(NAME_SEPARATOR).some((part) => {
        const words = part.split(CAMEL_BREAK);
        return words.some((word, index) => PASSWORD_PART.test(word) || PASSWORD_PART.test(word + (words[index + 1] ?? '')));
    });
}
/** One flat JSON-like object, for text that does not parse as JSON (single quotes, a cut-off dump). */
const OBJECT = /\{[^{}]*\}/g;
const JSON_TYPE_PASSWORD = /"type"\s*:\s*"password"/i;
const JSON_NAME = /"(?:name|id)"\s*:\s*"((?:[^"\\]|\\.)*)"/gi;
const JSON_VALUE = /"value"\s*:\s*"((?:[^"\\]|\\.)*)"/i;
/** Where an `<input ...>` tag of markup starts. */
const INPUT_START = /<input\b/gi;
/** The `type` and `value` attributes by their whole names, so `data-type` or `data-value` is never taken for them. */
const TAG_TYPE_PASSWORD = /(?:^|[\s"'/])type\s*=\s*["']?password\b/i;
const TAG_NAME = /(?:^|[\s"'/])(?:name|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const TAG_VALUE = /(?:^|[\s"'/])value\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
/** A `|`-joined record of one input, its tag first: `INPUT|password|id|name|value`. */
const PIPE_RECORD = /^\s*input\|/i;
/** The fields of a full pipe record before its value: the tag, the type, the id and the name. */
const PIPE_HEAD = 4;
/** What a page shows for a hidden value: bullets (stars and repeats are `isPlaceholderValue`'s). */
const MASK = /^[•●·]+$/;
/** Undoes the JSON string escapes a name may hold, to test it as the page has it. */
function jsonText(raw) {
    try {
        const parsed = JSON.parse(`"${raw}"`);
        return typeof parsed === 'string' ? parsed : raw;
    }
    catch {
        return raw;
    }
}
/** A JSON string literal, its text as printed (escapes and all). */
const STRING_LITERAL = /"((?:[^"\\]|\\.)*)"/g;
/**
 * The value a page's password field holds, as a form or DOM dump shows it in a tool's result: a `|`-joined input
 * record, a JSON object per input, or `<input>` markup. The value has no shape of its own and sits under the plain key
 * `value`; the field's type (`password`) or a password-like name or id beside it is what marks it. Output-only, like
 * `EnvAssignments`.
 */
export class FormFields {
    /**
     * Every password field's value in `text` as the text shows it, in the order found; an empty, masked or placeholder
     * value passes. A value is named only in a form `text` holds, so each one named is one the redactor can cut.
     */
    hitsIn(text) {
        const values = [...pipeValues(text), ...jsonValues(text), ...tagValues(text)].map((value) => value.trim());
        return [...new Set(values)]
            .filter((value) => isFieldSecret(value) && text.includes(value))
            .map((value) => ({ id: 'form-password', description: 'value of a password field', value }));
    }
}
/**
 * The value of each `INPUT|...` record whose type, name or id marks a password. A full record's value is everything
 * after its four head fields, `|` and all, since a value may hold one; a shorter record's is its last field.
 */
function pipeValues(text) {
    return text.split(/\r?\n/).flatMap((line) => {
        if (!PIPE_RECORD.test(line))
            return [];
        const fields = line.trim().split('|');
        if (fields.length < 3)
            return [];
        const head = fields.length > PIPE_HEAD ? fields.slice(1, PIPE_HEAD) : fields.slice(1, -1);
        const marks = head.some((field) => field.toLowerCase() === 'password' || isPasswordName(field));
        if (!marks)
            return [];
        return [fields.length > PIPE_HEAD ? fields.slice(PIPE_HEAD).join('|') : (fields[fields.length - 1] ?? '')];
    });
}
/**
 * The `value` of each JSON object whose `type` is `password` or whose `name` or `id` marks one. Each balanced
 * `{...}` of the text that parses is walked, nested objects and JSON held as a string included, after a stray `{`
 * that never closes and inside a span that does not parse too; the rest of the text is read by the flat-object
 * patterns.
 */
function jsonValues(text) {
    const found = [];
    const rest = [];
    let from = 0;
    walkSpans(text, (start, end) => {
        const printed = printedValues(text.slice(start, end), 0);
        if (printed === undefined)
            return false;
        found.push(...printed);
        rest.push(text.slice(from, start));
        from = end;
        return true;
    });
    rest.push(text.slice(from));
    return [...found, ...flatObjectValues(rest.join(' '))];
}
/**
 * The password values the JSON text `json` holds, each in the forms `json` shows it: the string literal as written
 * (a `\"`, `\\` or `\u` escape kept), so the redactor finds the text the result shows. A value inside JSON held as a
 * string is escaped once more, as the outer string shows it. Undefined when `json` does not parse.
 */
function printedValues(json, depth) {
    const parsed = parseJson(json);
    if (parsed === undefined)
        return undefined;
    const values = [];
    const held = [];
    walk(parsed, values, held);
    if (values.length === 0 && held.length === 0)
        return [];
    const literals = new Map();
    for (const [, raw = ''] of json.matchAll(STRING_LITERAL)) {
        const text = jsonText(raw);
        literals.set(text, [...(literals.get(text) ?? []), raw]);
    }
    const printed = values.flatMap((value) => [value, ...(literals.get(value) ?? []), escaped(value)]);
    const inner = depth >= MAX_DEPTH ? [] : held.flatMap((string) => printedValues(string, depth + 1) ?? []);
    return [...printed, ...inner.flatMap((value) => [value, escaped(value)])];
}
/** `text` as a JSON string literal holds it, without the quotes. */
function escaped(text) {
    return JSON.stringify(text).slice(1, -1);
}
/** How deep `printedValues` reads JSON held as a string inside JSON: a dump nests a few such strings, never hundreds. */
const MAX_DEPTH = 16;
function parseJson(text) {
    try {
        const parsed = JSON.parse(text);
        return parsed;
    }
    catch {
        return undefined;
    }
}
/**
 * Collects the password values a parsed JSON value holds at any depth into `values`, and each string that looks like
 * a JSON object into `held`, to read as JSON of its own. It walks with a stack of its own and no depth cap, in the
 * order a recursive walk would: a DOM dump of a real page nests deeper than any small cap, and `JSON.parse` has already
 * bounded what the value holds.
 */
function walk(root, values, held) {
    const stack = [root];
    while (stack.length > 0) {
        const node = stack.pop();
        if (typeof node === 'string') {
            if (node.trimStart().startsWith('{'))
                held.push(node);
        }
        else if (Array.isArray(node)) {
            for (let index = node.length - 1; index >= 0; index -= 1)
                stack.push(node[index]);
        }
        else if (isRecord(node)) {
            if (typeof node['value'] === 'string' && marksPassword(node))
                values.push(node['value']);
            const children = Object.values(node);
            for (let index = children.length - 1; index >= 0; index -= 1)
                stack.push(children[index]);
        }
    }
}
function marksPassword(record) {
    const type = record['type'];
    if (typeof type === 'string' && type.toLowerCase() === 'password')
        return true;
    return [record['name'], record['id']].some((name) => typeof name === 'string' && isPasswordName(name));
}
/**
 * How often the brace scan starts over, past a `{` that never closes or inside a span that does not parse, before the
 * flat patterns read the rest. Each resume reads on to the end of the text at most, so the scan reads at most 33 times
 * its length.
 */
const MAX_RESUMES = 32;
/**
 * Gives `take` the start and end of each balanced `{...}` of `text`, outermost first and from left to right, a brace
 * inside a JSON string not counted; `take` says whether it took the span (it parses). A span taken is not read again.
 * One it refuses is scanned again from just after its `{` when it holds another, so an object wrapped in text that is
 * not JSON is still found, and so is one after a `{` that never closes. Both count against `MAX_RESUMES`: past it a
 * refused span is skipped and a `{` left open ends the scan.
 * `cost`, when given, gets the characters the scan read, so a test bounds the work rather than the time it took.
 */
export function walkSpans(text, take, cost) {
    let from = 0;
    let resumes = 0;
    while (from < text.length) {
        const start = text.indexOf('{', from);
        const end = start === -1 ? undefined : spanEnd(text, start);
        if (cost !== undefined)
            cost.scanned += (end ?? text.length) - from;
        if (start === -1)
            return;
        if (end !== undefined && (take(start, end) || resumes === MAX_RESUMES || !holdsBrace(text, start, end))) {
            from = end;
            continue;
        }
        if (resumes === MAX_RESUMES)
            return;
        resumes += 1;
        from = start + 1;
    }
}
/** True when the span from `start` to `end` holds another `{` after its first. */
function holdsBrace(text, start, end) {
    return text.slice(start + 1, end).includes('{');
}
/** Where the balanced `{...}` that starts at `start` ends, a brace inside a JSON string not counted; undefined when it never closes. */
function spanEnd(text, start) {
    let depth = 0;
    let inString = false;
    for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
            if (char === '\\')
                index += 1;
            else if (char === '"')
                inString = false;
        }
        else if (char === '"') {
            inString = true;
        }
        else if (char === '{') {
            depth += 1;
        }
        else if (char === '}') {
            depth -= 1;
            if (depth === 0)
                return index + 1;
        }
    }
    return undefined;
}
/** The `value` of each flat object in text that is not JSON, by the patterns, as printed and unescaped. */
function flatObjectValues(text) {
    return [...text.matchAll(OBJECT)].flatMap(([object]) => {
        const value = JSON_VALUE.exec(object)?.[1];
        if (value === undefined)
            return [];
        const named = [...object.matchAll(JSON_NAME)].some(([, name = '']) => isPasswordName(jsonText(name)));
        return JSON_TYPE_PASSWORD.test(object) || named ? [value, jsonText(value)] : [];
    });
}
/** The `value` attribute of each `<input>` tag typed `password` or with a password name or id. */
function tagValues(text) {
    return inputTags(text).flatMap((tag) => {
        const named = [...tag.matchAll(TAG_NAME)].some((match) => isPasswordName(match[1] ?? match[2] ?? match[3] ?? ''));
        if (!TAG_TYPE_PASSWORD.test(tag) && !named)
            return [];
        const match = TAG_VALUE.exec(tag);
        const value = match?.[1] ?? match?.[2] ?? match?.[3];
        return value === undefined ? [] : [value];
    });
}
/**
 * Each `<input ...>` tag of `text`, a `>` inside a quoted attribute not ending it. A tag left open by a quote that
 * never closes ends at its first `>` instead, and so does every later one, so a long result is read in one pass
 * rather than once per tag start.
 */
function inputTags(text) {
    const tags = [];
    let quoteAware = true;
    INPUT_START.lastIndex = 0;
    for (let start = INPUT_START.exec(text); start !== null; start = INPUT_START.exec(text)) {
        const end = quoteAware ? quotedTagEnd(text, start.index) : text.indexOf('>', start.index);
        if (end === -1 && quoteAware) {
            quoteAware = false;
            INPUT_START.lastIndex = start.index;
            continue;
        }
        if (end === -1)
            break;
        tags.push(text.slice(start.index, end + 1));
        INPUT_START.lastIndex = end + 1;
    }
    return tags;
}
/** The index of the `>` that ends the tag at `start`, skipping quoted attribute values; -1 when none does. */
function quotedTagEnd(text, start) {
    let quote;
    for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (quote !== undefined) {
            if (char === quote)
                quote = undefined;
        }
        else if (char === '"' || char === "'") {
            quote = char;
        }
        else if (char === '>') {
            return index;
        }
    }
    return -1;
}
/**
 * True when a password field's value is one to hide: not a mask and not a placeholder. Every place a found value
 * appears is replaced, so `isPlaceholderValue`'s floor on length also keeps a short value from cutting up the result.
 */
function isFieldSecret(value) {
    return !MASK.test(value) && !isPlaceholderValue(value);
}

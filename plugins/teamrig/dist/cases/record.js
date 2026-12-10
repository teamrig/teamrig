import { isRecord, isStringArray } from "../core/guards.js";
import { VERSION_FIELD } from "../core/jsonl.js";
import { hasUnprintable } from "../core/printable.js";
import { TASK_ID } from "../register/model.js";
/**
 * A case record (#2539, step 1 in #2931): what a team learned from one bug, incident, owner-decided task, reopen, dead
 * end (an approach given up, so recall can say not to try it again) or #2590 change, kept so a later session does not repeat a step already corrected. One Markdown file per record under
 * `<team home>/cases/`: a JSON header between a `---json` line and a `---` line, then the body's sections. The files
 * are the source of truth; a recall index (step 2) is derived from them and never written back.
 *
 * The header is held to `case-record.schema.json`, shipped beside the CLI for other readers; this module is the
 * check teamrig runs, kept equal to the schema by src/cases/schema.test.ts, as the config parser is to its schema.
 */
/** The header format this code reads and writes; a newer one reads as `newer` and refuses an update. */
export const CASE_RECORD_FORMAT = 1;
export const CASE_KINDS = ['bug', 'incident', 'decision', 'reopen', 'dead-end', 'change'];
/**
 * `draft` until the owning session adds the why; only `confirmed` records are recalled. A draft the owning session
 * turns down is `dropped`, and its file stays. The value is in format 1 so a later writer of it (#2931's handover
 * capture) needs no format raise; no call writes it yet.
 */
export const CASE_STATUSES = ['draft', 'confirmed', 'dropped'];
/** A record's id, `C<n>`: a prefix of its own, so it never reads as a task id. */
export const CASE_ID = /^C[1-9]\d{0,8}$/;
/** An area tag: what a filter and a recall hit line name. */
export const AREA_TAG = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The longest title, so a record lists on one line. */
export const TITLE_MAX = 200;
/** The longest entry of a list field or a context word: a link, a session, a model name. */
export const FIELD_MAX = 500;
/** The body's sections, in order: a record of any kind but `change`. */
export const CASE_SECTIONS = ['Situation', 'What was done', 'What failed', 'Why', 'What changed'];
/** A `change` record's sections, as #2590 agreed them. */
export const CHANGE_SECTIONS = ['What changed', 'Why', 'Expected effect', 'Measured effect'];
/** The section the owning session fills when it confirms a draft. */
export const WHY_SECTION = 'Why';
const HEADER_KEYS = ['v', 'id', 'kind', 'title', 'status', 'tasks', 'links', 'areas', 'decidedBy', 'at', 'context', 'supersedes', 'change'];
const CONTEXT_KEYS = ['model', 'cli', 'teamSize'];
/** The header fields every record holds; `change` is required on a `change` record alone. */
export const REQUIRED_HEADER_KEYS = HEADER_KEYS.filter((key) => key !== 'change');
export const HEADER_FIELD_KEYS = HEADER_KEYS;
export const CONTEXT_FIELD_KEYS = CONTEXT_KEYS;
const HEADER = /^---json\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/;
function isOneOf(list, value) {
    return list.some((entry) => entry === value);
}
function isOneLine(text, max) {
    return text.trim() !== '' && text.length <= max && !/[\r\n]/.test(text) && !hasUnprintable(text);
}
function listProblems(record, key, entryOk, what) {
    const value = record[key];
    if (!isStringArray(value)) {
        return [`${key} is not a list of text`];
    }
    const bad = value.filter((entry) => !entryOk(entry));
    const repeated = value.filter((entry, index) => value.indexOf(entry) !== index);
    return [...bad.map((entry) => `${key} holds ${JSON.stringify(entry.slice(0, 60))}, not ${what}`), ...(repeated.length > 0 ? [`${key} names ${repeated[0]} twice`] : [])];
}
function contextProblems(value) {
    if (!isRecord(value)) {
        return ['context is not an object'];
    }
    const unknown = Object.keys(value).filter((key) => !isOneOf(CONTEXT_KEYS, key));
    const problems = unknown.map((key) => `context holds an unknown field ${key}`);
    for (const key of ['model', 'cli']) {
        const word = value[key];
        if (typeof word !== 'string' || !isOneLine(word, FIELD_MAX)) {
            problems.push(`context.${key} is not one line of text`);
        }
    }
    const size = value['teamSize'];
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) {
        problems.push('context.teamSize is not a whole number of at least 1');
    }
    return problems;
}
/**
 * Every way a header object breaks the format, empty for a good one. Unknown fields are refused, as the schema's
 * `additionalProperties: false` does: a new field raises CASE_RECORD_FORMAT, so an older teamrig reads the record as
 * `newer` and never rewrites it without the field.
 */
export function headerProblems(record) {
    const problems = [];
    const unknown = Object.keys(record).filter((key) => !isOneOf(HEADER_KEYS, key));
    problems.push(...unknown.map((key) => `the header holds an unknown field ${key}`));
    const missing = REQUIRED_HEADER_KEYS.filter((key) => !(key in record));
    problems.push(...missing.map((key) => `the header has no ${key}`));
    if (missing.length > 0) {
        return problems;
    }
    if (record[VERSION_FIELD] !== CASE_RECORD_FORMAT) {
        problems.push(`v is not ${CASE_RECORD_FORMAT}`);
    }
    const { id, kind, title, status, decidedBy, at } = record;
    if (typeof id !== 'string' || !CASE_ID.test(id)) {
        problems.push('id is not C<n>');
    }
    if (!isOneOf(CASE_KINDS, kind)) {
        problems.push(`kind is not one of ${CASE_KINDS.join(', ')}`);
    }
    if (typeof title !== 'string' || !isOneLine(title, TITLE_MAX)) {
        problems.push(`title is not one line of at most ${TITLE_MAX} characters`);
    }
    if (!isOneOf(CASE_STATUSES, status)) {
        problems.push(`status is not one of ${CASE_STATUSES.join(', ')}`);
    }
    problems.push(...listProblems(record, 'tasks', (entry) => TASK_ID.test(entry), 'a task id'));
    problems.push(...listProblems(record, 'links', (entry) => isOneLine(entry, FIELD_MAX), 'one line of text'));
    problems.push(...listProblems(record, 'areas', (entry) => AREA_TAG.test(entry), 'an area tag'));
    problems.push(...listProblems(record, 'supersedes', (entry) => CASE_ID.test(entry) && entry !== id, 'another record id'));
    if (typeof decidedBy !== 'string' || !isOneLine(decidedBy, FIELD_MAX)) {
        problems.push('decidedBy is not one line of text');
    }
    if (typeof at !== 'string' || Number.isNaN(Date.parse(at)) || !at.endsWith('Z')) {
        problems.push('at is not a UTC time');
    }
    problems.push(...contextProblems(record['context']));
    const change = record['change'];
    if (kind === 'change' && !isRecord(change)) {
        problems.push('a change record has no change object');
    }
    if (kind !== 'change' && change !== undefined) {
        problems.push('only a change record holds a change object');
    }
    return problems;
}
/** The header as stored. */
export function headerRecord(header) {
    return {
        [VERSION_FIELD]: CASE_RECORD_FORMAT,
        id: header.id,
        kind: header.kind,
        title: header.title,
        status: header.status,
        tasks: header.tasks,
        links: header.links,
        areas: header.areas,
        decidedBy: header.decidedBy,
        at: new Date(header.at).toISOString(),
        context: { model: header.context.model, cli: header.context.cli, teamSize: header.context.teamSize },
        supersedes: header.supersedes,
        ...(header.change === undefined ? {} : { change: header.change }),
    };
}
/** A header object `headerProblems` passed, as the typed header. */
function headerOf(record) {
    const { id, kind, title, status, tasks, links, areas, decidedBy, at, context, supersedes, change } = record;
    if (typeof id !== 'string' || !isOneOf(CASE_KINDS, kind) || typeof title !== 'string' || !isOneOf(CASE_STATUSES, status)) {
        return undefined;
    }
    if (!isStringArray(tasks) || !isStringArray(links) || !isStringArray(areas) || !isStringArray(supersedes)) {
        return undefined;
    }
    if (typeof decidedBy !== 'string' || typeof at !== 'string' || !isRecord(context)) {
        return undefined;
    }
    const { model, cli, teamSize } = context;
    if (typeof model !== 'string' || typeof cli !== 'string' || typeof teamSize !== 'number') {
        return undefined;
    }
    const base = { id, kind, title, status, tasks, links, areas, decidedBy, at: Date.parse(at), context: { model, cli, teamSize }, supersedes };
    return isRecord(change) ? { ...base, change } : base;
}
/** A record file's text, read: its header checked, its body as written. */
export function parseCaseFile(text) {
    const match = HEADER.exec(text);
    if (match === null) {
        return { state: 'unreadable', problems: ['it does not start with a ---json header ended by a --- line'] };
    }
    let value;
    try {
        value = JSON.parse(match[1] ?? '');
    }
    catch {
        return { state: 'unreadable', problems: ['its header is not JSON'] };
    }
    if (!isRecord(value)) {
        return { state: 'unreadable', problems: ['its header is not a JSON object'] };
    }
    const version = value[VERSION_FIELD];
    if (typeof version === 'number' && Number.isInteger(version) && version > CASE_RECORD_FORMAT) {
        return { state: 'newer', version };
    }
    const problems = headerProblems(value);
    const header = problems.length === 0 ? headerOf(value) : undefined;
    if (header === undefined) {
        return { state: 'unreadable', problems: problems.length > 0 ? problems : ['its header does not read'] };
    }
    return { state: 'read', record: { header, body: match[2] ?? '' } };
}
/** A record as its file's text: the header as indented JSON, so a person reads and diffs it, then the body. */
export function formatCaseFile(record) {
    const body = record.body.endsWith('\n') || record.body === '' ? record.body : `${record.body}\n`;
    return `---json\n${JSON.stringify(headerRecord(record.header), null, 2)}\n---\n${body}`;
}
/** The sections a record of this kind holds. */
export function sectionsOf(kind) {
    return kind === 'change' ? CHANGE_SECTIONS : CASE_SECTIONS;
}
/**
 * A section's text made safe to hold: a line that would read as a section heading (`## ` after any indent) gets a
 * backslash before its first `#`, so text a task or a why carries never starts, ends or shadows a section. Markdown
 * shows the line as typed. The indent is any white space but a line break, the same set `sectionText`'s trim drops
 * (NBSP, BOM, VT, FF and the wide spaces as well as spaces and tabs).
 */
export function sectionSafe(text) {
    return text.replace(/^([^\S\r\n]*)(?=## )/gm, '$1\\');
}
/** A body from its sections' texts, every section of the kind present in order, an empty one left empty. */
export function caseBody(kind, texts) {
    return sectionsOf(kind)
        .map((name) => {
        const text = sectionSafe((texts[name] ?? '').trim());
        return text === '' ? `## ${name}\n` : `## ${name}\n\n${text}\n`;
    })
        .join('\n');
}
/** A section's text in a body, trimmed; undefined when the body has no such section. */
export function sectionText(body, name) {
    const lines = body.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim() === `## ${name}`);
    if (start < 0) {
        return undefined;
    }
    const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
    return lines
        .slice(start + 1, end < 0 ? undefined : end)
        .join('\n')
        .trim();
}
/** The body with one section's text replaced, the section added at the end when the body lacks it. */
export function withSection(body, name, text) {
    const lines = body.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim() === `## ${name}`);
    const block = [`## ${name}`, '', sectionSafe(text.trim()), ''];
    if (start < 0) {
        const kept = body.trimEnd();
        return `${kept === '' ? '' : `${kept}\n\n`}${block.join('\n')}`;
    }
    const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
    const after = end < 0 ? [] : lines.slice(end);
    return [...lines.slice(0, start), ...block, ...after].join('\n').replace(/\n*$/, '\n');
}

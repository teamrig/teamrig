import { isRecord, isStringArray, parseTrustRule } from "../../../plugin-api/index.js";
import { isSite, projectKey } from "./site.js";
/** A pick as one short line, the text a scope mark keeps and a preview shows: `jql <text>`. */
export function pickText(pick) {
    return `jql ${pick.jql}`;
}
/**
 * The ways a user may sign a site in. A scoped API token reads only what it was granted, so it is the default; a
 * classic token acts as the whole account and is warned of wherever it is used.
 */
export const SIGN_IN_METHODS = ['scoped-token', 'classic-token'];
function isSignInMethod(value) {
    return SIGN_IN_METHODS.some((method) => method === value);
}
/** The section's keys, each beside the line the declaration says of it. */
export const CONFIG_KEYS = {
    site: "the Jira Cloud site's name, the part before .atlassian.net",
    projects: 'the projects the team works in: a key as Jira spells it (ENG), or { key, pick } whose pick, { jql: <text> }, the import takes in place of assigned and labels',
    issueType: "the issue type a new issue opens as; without it a Task, or the project's first type that is no sub-task",
    people: "the account ids whose issues the import takes beside the signed-in account's own (sync.scope.assigned team), and whose comments answer a thread for the response clock",
    trust: 'whose issues become tasks as written: inside, never and edits for the site, and projects for one project',
    signIn: 'how the site is signed in to: scoped-token (the default) or classic-token, which acts as the whole account and warns',
};
/** The account kinds Jira gives a reporter; a reporter with none is anonymous. */
export const ACCOUNT_TYPES = ['atlassian', 'customer', 'app'];
/**
 * A Jira Cloud account id: letters, digits, `:`, `_` and `-` (`5b10ac8d82e05b22cc7d4ef5`, `712020:2f6e…`). Held to
 * that shape, an id can be quoted into a search with nothing in it Jira would read as syntax.
 */
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
/** What a Jira trust rule may name: its account kinds, ids and project keys. */
const TRUST_SYNTAX = { accountTypes: ACCOUNT_TYPES, accountId: ACCOUNT_ID, projectKey };
/** The most account ids the section names, so a search's assignee clause stays a size Jira takes. */
export const MAX_PEOPLE = 100;
function shown(value) {
    return JSON.stringify(value);
}
function siteOf(value, report) {
    if (value === undefined) {
        return undefined;
    }
    const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (isSite(name)) {
        return name;
    }
    report('site', `must be the site's name, the part before .atlassian.net (acme for acme.atlassian.net), not ${shown(value)}`);
    return undefined;
}
/**
 * Why a JQL pick cannot be wrapped as `project = "<key>" AND (<text>)`, or undefined when it can. Its quotes and
 * parentheses must balance, so nothing in it closes the wrapping's parenthesis and reaches another project; it may
 * not order the search, which the import does itself, nor hold a `;` or any control character, a line break too.
 */
export function jqlProblem(text) {
    if (text.trim() === '') {
        return 'is empty';
    }
    if (/[\u0000-\u001f\u007f]/.test(text)) {
        return 'holds a line break or another control character';
    }
    if (text.includes(';')) {
        return 'holds a ;';
    }
    if (/\border\s+by\b/i.test(text)) {
        return 'orders the search (ORDER BY), which the import does itself';
    }
    let quote;
    let depth = 0;
    for (let index = 0; index < text.length; index += 1) {
        const char = text.charAt(index);
        if (quote !== undefined) {
            if (char === '\\') {
                index += 1;
            }
            else if (char === quote) {
                quote = undefined;
            }
        }
        else if (char === '"' || char === "'") {
            quote = char;
        }
        else if (char === '(') {
            depth += 1;
        }
        else if (char === ')') {
            depth -= 1;
            if (depth < 0) {
                return 'closes a parenthesis it never opened';
            }
        }
    }
    if (quote !== undefined) {
        return `leaves a ${quote} quote open`;
    }
    return depth === 0 ? undefined : 'leaves a parenthesis open';
}
const PICK_SHAPE = 'must be { "jql": "<text>" }';
/** Why a board pick is refused, and the JQL pick that reads the same issues with no new scope. */
const BOARD_REFUSED = 'is not read: a board needs a Jira Software scope the sign-in does not ask for; write the board\'s filter as a JQL pick, { "jql": "filter = <the filter\'s id>" }';
function pickOf(value, where, report) {
    if (!isRecord(value) || Object.keys(value).length !== 1) {
        report(where, `${PICK_SHAPE}, not ${shown(value)}`);
        return undefined;
    }
    const { board, jql } = value;
    if (board !== undefined) {
        report(`${where}.board`, BOARD_REFUSED);
        return undefined;
    }
    if (jql === undefined) {
        report(where, `${PICK_SHAPE}, not ${shown(value)}`);
        return undefined;
    }
    if (typeof jql !== 'string') {
        report(`${where}.jql`, `must be a JQL text, not ${shown(jql)}`);
        return undefined;
    }
    const problem = jqlProblem(jql);
    if (problem !== undefined) {
        report(`${where}.jql`, `${problem}: ${shown(jql)}`);
        return undefined;
    }
    return { jql: jql.trim() };
}
const KEY_SHAPE = 'must be a project key, a letter then letters, digits or _ (ENG), not';
/** One entry of the list: a key alone, or `{ key, pick }`; undefined, reported, when either part is wrong. */
function projectOf(entry, where, report) {
    if (typeof entry === 'string') {
        const key = projectKey(entry.trim());
        if (key === undefined) {
            report(where, `${KEY_SHAPE} ${shown(entry)}`);
        }
        return key === undefined ? undefined : { key, pick: undefined };
    }
    if (!isRecord(entry)) {
        report(where, `must be a project key (ENG) or { "key": "ENG", "pick": ... }, not ${shown(entry)}`);
        return undefined;
    }
    const extra = Object.keys(entry).filter((name) => name !== 'key' && name !== 'pick');
    if (extra.length > 0) {
        report(where, `takes only key and pick, not ${extra.join(', ')}`);
        return undefined;
    }
    const written = entry['key'];
    const key = typeof written === 'string' ? projectKey(written.trim()) : undefined;
    if (key === undefined) {
        report(`${where}.key`, `${KEY_SHAPE} ${shown(written)}`);
        return undefined;
    }
    if (entry['pick'] === undefined) {
        return { key, pick: undefined };
    }
    const pick = pickOf(entry['pick'], `${where}.pick`, report);
    return pick === undefined ? undefined : { key, pick };
}
function projectsOf(value, report) {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value)) {
        report('projects', 'must be a list of projects, each a key as Jira spells it or { key, pick } (["ENG"])');
        return [];
    }
    const projects = [];
    value.forEach((entry, index) => {
        const project = projectOf(entry, `projects[${index}]`, report);
        if (project === undefined) {
            return;
        }
        if (projects.some(({ key }) => key === project.key)) {
            report(`projects[${index}]`, `names ${project.key} a second time`);
        }
        else {
            projects.push(project);
        }
    });
    return projects;
}
function issueTypeOf(value, report) {
    if (value === undefined) {
        return undefined;
    }
    const name = typeof value === 'string' ? value.trim() : '';
    if (name !== '' && !/[\r\n]/.test(name)) {
        return name;
    }
    report('issueType', `must be the name of an issue type on one line, as the project lists it (Task), not ${shown(value)}`);
    return undefined;
}
function peopleOf(value, report) {
    if (value === undefined) {
        return [];
    }
    if (!isStringArray(value)) {
        report('people', 'must be a list of Jira account ids (["5b10ac8d82e05b22cc7d4ef5"])');
        return [];
    }
    const ids = [];
    value.forEach((entry, index) => {
        const id = entry.trim();
        if (!ACCOUNT_ID.test(id)) {
            report(`people[${index}]`, `must be a Jira account id, letters, digits, :, _ or - (5b10ac8d82e05b22cc7d4ef5), not ${shown(entry)}`);
        }
        else if (ids.includes(id)) {
            report(`people[${index}]`, `names ${id} a second time`);
        }
        else if (ids.length === MAX_PEOPLE) {
            report(`people[${index}]`, `is past the ${MAX_PEOPLE} account ids the section may name`);
        }
        else {
            ids.push(id);
        }
    });
    return ids;
}
function signInOf(value, report) {
    if (value === undefined || isSignInMethod(value)) {
        return value ?? 'scoped-token';
    }
    report('signIn', `must be one of ${SIGN_IN_METHODS.join(', ')}, not ${shown(value)}`);
    return 'scoped-token';
}
/**
 * Reads the section as the team's JSON holds it. Total: a wrong key is reported and reads as if it were left out.
 * A project is named by its key alone, so a section that lists projects and no site is reported too: nothing says
 * where they live.
 */
export function parseJiraConfig(section, report) {
    const site = siteOf(section['site'], report);
    const projects = projectsOf(section['projects'], report);
    if (section['site'] === undefined && projects.length > 0) {
        report('site', 'must name the site its projects live on');
    }
    return {
        site,
        projects,
        issueType: issueTypeOf(section['issueType'], report),
        people: peopleOf(section['people'], report),
        trust: parseTrustRule(section['trust'], 'trust', TRUST_SYNTAX, report),
        signIn: signInOf(section['signIn'], report),
    };
}

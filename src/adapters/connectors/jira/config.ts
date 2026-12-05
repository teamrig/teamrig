import { isRecord, isStringArray, parseTrustRule, type ConfigReport, type JsonRecord, type SiteTrust, type TrustSyntax } from '../../../plugin-api/index.ts';
import { isSite, projectKey } from './site.ts';

/**
 * The Jira connector's section of the team config (`connectors.jira`): which site the team's issues live on, which
 * of its projects the team works in, the type a new issue opens as, and the accounts that count as the team's people
 * for the import scope and the response clock. Every key may be left out.
 */
export interface JiraConfig {
  /** The site's name, the part before `.atlassian.net`, in lowercase; undefined while the section names none. */
  readonly site: string | undefined;
  /** The site's projects the team works in, each key as Jira spells it and once, beside its own import pick if any. */
  readonly projects: readonly JiraProjectEntry[];
  /** The name of the type a new issue opens as; undefined for the connector's own pick (issue-type.ts). */
  readonly issueType: string | undefined;
  /**
   * The Jira account ids, each once, whose issues the import takes beside the signed-in account's own
   * (`sync.scope.assigned` = `team`), and whose comments, like the signed-in account's, answer a thread for the
   * response clock: Jira users have no login, so the team's people are named by account id.
   */
  readonly people: readonly string[];
  /**
   * Whose issues become tasks as written: the site's rule and each project's own (sync/trust-rule.ts). Left out, a
   * site account (accountType atlassian) is inside on a project anonymous users cannot browse.
   */
  readonly trust: SiteTrust;
  /** How the site is signed in to: the way the user picked, `scoped-token` when the section names none. */
  readonly signIn: JiraSignInMethod;
}

/**
 * Which of a project's issues the import takes in place of the scope's assigned and labels (T5087): those of a JQL
 * text, which the search wraps as `project = "<key>" AND (<text>)`. A board pick is refused, since reading a board
 * needs a Jira Software scope the sign-in does not ask for; `filter = <id>` reads the board's own filter instead.
 */
export interface JiraPick {
  readonly jql: string;
}

/** One project the section names: its key, and the pick that widens its import; undefined keeps the narrow default. */
export interface JiraProjectEntry {
  readonly key: string;
  readonly pick: JiraPick | undefined;
}

/** A pick as one short line, the text a scope mark keeps and a preview shows: `jql <text>`. */
export function pickText(pick: JiraPick): string {
  return `jql ${pick.jql}`;
}

/**
 * The ways a user may sign a site in. A scoped API token reads only what it was granted, so it is the default; a
 * classic token acts as the whole account and is warned of wherever it is used.
 */
export const SIGN_IN_METHODS = ['scoped-token', 'classic-token'] as const;

export type JiraSignInMethod = (typeof SIGN_IN_METHODS)[number];

function isSignInMethod(value: unknown): value is JiraSignInMethod {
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
} as const;

/** The account kinds Jira gives a reporter; a reporter with none is anonymous. */
export const ACCOUNT_TYPES = ['atlassian', 'customer', 'app'] as const;

/**
 * A Jira Cloud account id: letters, digits, `:`, `_` and `-` (`5b10ac8d82e05b22cc7d4ef5`, `712020:2f6e…`). Held to
 * that shape, an id can be quoted into a search with nothing in it Jira would read as syntax.
 */
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

/** What a Jira trust rule may name: its account kinds, ids and project keys. */
const TRUST_SYNTAX: TrustSyntax = { accountTypes: ACCOUNT_TYPES, accountId: ACCOUNT_ID, projectKey };

/** The most account ids the section names, so a search's assignee clause stays a size Jira takes. */
export const MAX_PEOPLE = 100;

function shown(value: unknown): string {
  return JSON.stringify(value);
}

function siteOf(value: unknown, report: ConfigReport): string | undefined {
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
export function jqlProblem(text: string): string | undefined {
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
  let quote: string | undefined;
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quote !== undefined) {
      if (char === '\\') {
        index += 1;
      } else if (char === quote) {
        quote = undefined;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(') {
      depth += 1;
    } else if (char === ')') {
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

function pickOf(value: unknown, where: string, report: ConfigReport): JiraPick | undefined {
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
function projectOf(entry: unknown, where: string, report: ConfigReport): JiraProjectEntry | undefined {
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

function projectsOf(value: unknown, report: ConfigReport): readonly JiraProjectEntry[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    report('projects', 'must be a list of projects, each a key as Jira spells it or { key, pick } (["ENG"])');
    return [];
  }
  const projects: JiraProjectEntry[] = [];
  value.forEach((entry: unknown, index) => {
    const project = projectOf(entry, `projects[${index}]`, report);
    if (project === undefined) {
      return;
    }
    if (projects.some(({ key }) => key === project.key)) {
      report(`projects[${index}]`, `names ${project.key} a second time`);
    } else {
      projects.push(project);
    }
  });
  return projects;
}

function issueTypeOf(value: unknown, report: ConfigReport): string | undefined {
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

function peopleOf(value: unknown, report: ConfigReport): readonly string[] {
  if (value === undefined) {
    return [];
  }
  if (!isStringArray(value)) {
    report('people', 'must be a list of Jira account ids (["5b10ac8d82e05b22cc7d4ef5"])');
    return [];
  }
  const ids: string[] = [];
  value.forEach((entry, index) => {
    const id = entry.trim();
    if (!ACCOUNT_ID.test(id)) {
      report(`people[${index}]`, `must be a Jira account id, letters, digits, :, _ or - (5b10ac8d82e05b22cc7d4ef5), not ${shown(entry)}`);
    } else if (ids.includes(id)) {
      report(`people[${index}]`, `names ${id} a second time`);
    } else if (ids.length === MAX_PEOPLE) {
      report(`people[${index}]`, `is past the ${MAX_PEOPLE} account ids the section may name`);
    } else {
      ids.push(id);
    }
  });
  return ids;
}

function signInOf(value: unknown, report: ConfigReport): JiraSignInMethod {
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
export function parseJiraConfig(section: JsonRecord, report: ConfigReport): JiraConfig {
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

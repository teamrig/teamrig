import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord, SiteTrust } from '../../../plugin-api/index.ts';
import { CONFIG_KEYS, jqlProblem, MAX_PEOPLE, parseJiraConfig, pickText, type JiraConfig, type JiraProjectEntry } from './config.ts';

const NO_TRUST_RULE: SiteTrust = { inside: undefined, never: [], edits: undefined, projects: new Map() };

interface Read {
  readonly config: JiraConfig;
  readonly problems: readonly string[];
}

/** The section as the connector reads it, beside every problem it reported, each as `<key> <problem>`. */
function read(section: JsonRecord): Read {
  const problems: string[] = [];
  const config = parseJiraConfig(section, (key, problem) => problems.push(`${key} ${problem}`));
  return { config, problems };
}

const NOTHING: JiraConfig = { site: undefined, projects: [], issueType: undefined, people: [], trust: NO_TRUST_RULE, signIn: 'scoped-token' };
const SITE = "site must be the site's name, the part before .atlassian.net (acme for acme.atlassian.net), not ";
const PROJECTS = 'projects must be a list of projects, each a key as Jira spells it or { key, pick } (["ENG"])';
const KEY = 'must be a project key, a letter then letters, digits or _ (ENG), not';
const ENTRY = 'must be a project key (ENG) or { "key": "ENG", "pick": ... }, not';
const PICK = 'must be { "jql": "<text>" }, not';
const ENG: JiraProjectEntry = { key: 'ENG', pick: undefined };
const OPS: JiraProjectEntry = { key: 'OPS', pick: undefined };
const ISSUE_TYPE = 'issueType must be the name of an issue type on one line, as the project lists it (Task), not ';
const PEOPLE = 'people must be a list of Jira account ids (["5b10ac8d82e05b22cc7d4ef5"])';
const ACCOUNT = 'must be a Jira account id, letters, digits, :, _ or - (5b10ac8d82e05b22cc7d4ef5), not';

describe("the Jira connector's config section (T4766)", () => {
  it('reads an empty section as no site, no project and its own pick of a type', () => {
    assert.deepEqual(read({}), { config: NOTHING, problems: [] });
  });

  it('reads the site in lowercase, each project key in capitals and the issue type as written', () => {
    assert.deepEqual(read({ site: ' Acme ', projects: ['ENG', 'ops', ' Web_2 '], issueType: ' Bug ' }), {
      config: { site: 'acme', projects: [ENG, OPS, { key: 'WEB_2', pick: undefined }], issueType: 'Bug', people: [], trust: NO_TRUST_RULE, signIn: 'scoped-token' },
      problems: [],
    });
    assert.deepEqual(read({ site: 'acme-labs' }).config, { ...NOTHING, site: 'acme-labs' });
  });

  it('declares the keys it reads, each with its line', () => {
    assert.deepEqual(Object.keys(CONFIG_KEYS), ['site', 'projects', 'issueType', 'people', 'trust', 'signIn']);
    assert.deepEqual(Object.keys(read({ site: 'acme' }).config), Object.keys(CONFIG_KEYS));
  });

  it('reads the sign-in the user picked, a scoped token when the section names none (T5922)', () => {
    assert.equal(read({}).config.signIn, 'scoped-token');
    assert.deepEqual(read({ signIn: 'classic-token' }), { config: { ...NOTHING, signIn: 'classic-token' }, problems: [] });
    assert.deepEqual(read({ signIn: 'scoped-token' }), { config: NOTHING, problems: [] });
  });

  it('reports a sign-in that is no method it knows, and reads the scoped token, never the wider classic one', () => {
    for (const signIn of ['classic', 'Classic-Token', '', 7, null, ['classic-token']]) {
      assert.deepEqual(read({ signIn }), { config: NOTHING, problems: [`signIn must be one of scoped-token, classic-token, not ${JSON.stringify(signIn)}`] }, JSON.stringify(signIn));
    }
  });

  it('reports a site that is no site name, one that could spell another host too, and reads none', () => {
    for (const site of ['acme.atlassian.net', 'https://acme.atlassian.net', 'acme/eng', 'evil.example', '', '-acme', 7, null, ['acme']]) {
      assert.deepEqual(read({ site }), { config: NOTHING, problems: [`${SITE}${JSON.stringify(site)}`] }, JSON.stringify(site));
    }
  });

  it('reports projects that are no list, and reads none', () => {
    for (const projects of ['ENG', { ENG: true }, 7, null]) {
      assert.deepEqual(read({ site: 'acme', projects }), { config: { ...NOTHING, site: 'acme' }, problems: [PROJECTS] }, JSON.stringify(projects));
    }
  });

  it('reports each entry that is no project key or names one again, by its place, and keeps the rest', () => {
    assert.deepEqual(read({ site: 'acme', projects: ['ENG', 'acme/eng', 'eng', '2FA', '', 'OPS', 7, null] }), {
      config: { ...NOTHING, site: 'acme', projects: [ENG, OPS] },
      problems: [
        `projects[1] ${KEY} "acme/eng"`,
        'projects[2] names ENG a second time',
        `projects[3] ${KEY} "2FA"`,
        `projects[4] ${KEY} ""`,
        `projects[6] ${ENTRY} 7`,
        `projects[7] ${ENTRY} null`,
      ],
    });
  });

  it('reads a project written as { key, pick } with a JQL pick, and one with no pick as its key alone (T5917)', () => {
    const projects = [{ key: ' eng ', pick: { jql: 'filter = 10042' } }, { key: 'OPS', pick: { jql: ' component = "Platform (core)" AND status != Done ' } }, { key: 'web' }];
    assert.deepEqual(read({ site: 'acme', projects }), {
      config: {
        ...NOTHING,
        site: 'acme',
        projects: [
          { key: 'ENG', pick: { jql: 'filter = 10042' } },
          { key: 'OPS', pick: { jql: 'component = "Platform (core)" AND status != Done' } },
          { key: 'WEB', pick: undefined },
        ],
      },
      problems: [],
    });
  });

  it('names a project a second time whether it was written as a key or as { key, pick } (T5917)', () => {
    assert.deepEqual(read({ site: 'acme', projects: ['ENG', { key: 'eng', pick: { jql: 'status != Done' } }] }), {
      config: { ...NOTHING, site: 'acme', projects: [ENG] },
      problems: ['projects[1] names ENG a second time'],
    });
  });

  it('reports an entry with a wrong key, a key past key and pick, or a pick of no known shape, and drops it (T5917)', () => {
    const cases: readonly [unknown, string][] = [
      [{ key: '2FA' }, `projects[0].key ${KEY} "2FA"`],
      [{ pick: { jql: 'a = b' } }, `projects[0].key ${KEY} undefined`],
      [{ key: 'ENG', board: 12 }, 'projects[0] takes only key and pick, not board'],
      [{ key: 'ENG', pick: 12 }, `projects[0].pick ${PICK} 12`],
      [{ key: 'ENG', pick: { all: true } }, `projects[0].pick ${PICK} {"all":true}`],
      [{ key: 'ENG', pick: { board: 1, jql: 'a = b' } }, `projects[0].pick ${PICK} {"board":1,"jql":"a = b"}`],
      [{ key: 'ENG', pick: {} }, `projects[0].pick ${PICK} {}`],
    ];
    for (const [entry, problem] of cases) {
      assert.deepEqual(read({ site: 'acme', projects: [entry] }), { config: { ...NOTHING, site: 'acme' }, problems: [problem] }, JSON.stringify(entry));
    }
  });

  it('refuses a board pick of any value, naming the JQL pick that reads its filter with no new scope (T5917)', () => {
    for (const board of [12, 0, '12', null]) {
      assert.deepEqual(read({ site: 'acme', projects: [{ key: 'ENG', pick: { board } }] }), {
        config: { ...NOTHING, site: 'acme' },
        problems: [`projects[0].pick.board is not read: a board needs a Jira Software scope the sign-in does not ask for; write the board's filter as a JQL pick, { "jql": "filter = <the filter's id>" }`],
      }, JSON.stringify(board));
    }
  });

  it('reports a JQL pick the search could not wrap inside its project, saying why (T5917)', () => {
    const cases: readonly [unknown, string][] = [
      [7, 'must be a JQL text, not 7'],
      ['  ', 'is empty: "  "'],
      ['status = Done) OR (project = OTHER', 'closes a parenthesis it never opened: "status = Done) OR (project = OTHER"'],
      ['(status = Done', 'leaves a parenthesis open: "(status = Done"'],
      ['summary ~ "open', 'leaves a " quote open: "summary ~ \\"open"'],
      ["summary ~ 'open", `leaves a ' quote open: "summary ~ 'open"`],
      ['status = Done order  BY created', 'orders the search (ORDER BY), which the import does itself: "status = Done order  BY created"'],
      ['status = Done; drop', 'holds a ;: "status = Done; drop"'],
      ['status = Done\nOR project = OTHER', 'holds a line break or another control character: "status = Done\\nOR project = OTHER"'],
    ];
    for (const [jql, problem] of cases) {
      assert.deepEqual(read({ site: 'acme', projects: [{ key: 'ENG', pick: { jql } }] }).problems, [`projects[0].pick.jql ${problem}`], JSON.stringify(jql));
    }
  });

  it('takes a JQL pick whose parentheses and quotes sit inside a quoted text, an escaped quote too (T5917)', () => {
    for (const jql of ['summary ~ ")"', "summary ~ '(('", 'summary ~ "say \\"hi\\" (x"', 'labels in (a, b) AND (status != Done)']) {
      assert.deepEqual(jqlProblem(jql), undefined, jql);
    }
  });

  it('shows a pick as one short line (T5917)', () => {
    assert.equal(pickText({ jql: 'status != Done' }), 'jql status != Done');
  });

  it('reports projects with no site to live on, once, and not beside a site that is already reported', () => {
    assert.deepEqual(read({ projects: ['ENG'] }), { config: { ...NOTHING, projects: [ENG] }, problems: ['site must name the site its projects live on'] });
    assert.deepEqual(read({ projects: [] }), { config: NOTHING, problems: [] });
    assert.deepEqual(read({ site: 'a.b', projects: ['ENG'] }).problems, [`${SITE}"a.b"`]);
  });

  it('reports an issue type that is no name on one line, and reads the pick of the connector', () => {
    for (const issueType of ['', '  ', 'Bug\nTask', 7, null, ['Bug']]) {
      assert.deepEqual(read({ issueType }), { config: NOTHING, problems: [`${ISSUE_TYPE}${JSON.stringify(issueType)}`] }, JSON.stringify(issueType));
    }
  });

  it('reads the people as trimmed account ids, each once (T5013)', () => {
    assert.deepEqual(read({ people: [' 5b10ac8d82e05b22cc7d4ef5 ', '712020:2f6e-a_b'] }).config, { ...NOTHING, people: ['5b10ac8d82e05b22cc7d4ef5', '712020:2f6e-a_b'] });
  });

  it('reports people that are no list of ids, and reads none (T5013)', () => {
    for (const people of ['abc', { abc: true }, ['abc', 7], null]) {
      assert.deepEqual(read({ people }), { config: NOTHING, problems: [PEOPLE] }, JSON.stringify(people));
    }
  });

  it('reports each person that is no account id, names one again or is past the bound, and keeps the rest (T5013)', () => {
    assert.deepEqual(read({ people: ['abc', 'a"b', 'abc', '', 'x y', 'def'] }), {
      config: { ...NOTHING, people: ['abc', 'def'] },
      problems: [
        `people[1] ${ACCOUNT} "a\\"b"`,
        'people[2] names abc a second time',
        `people[3] ${ACCOUNT} ""`,
        `people[4] ${ACCOUNT} "x y"`,
      ],
    });
    const many = Array.from({ length: MAX_PEOPLE + 1 }, (_, index) => `id${index}`);
    const read101 = read({ people: many });
    assert.deepEqual(read101.config.people, many.slice(0, MAX_PEOPLE));
    assert.deepEqual(read101.problems, [`people[${MAX_PEOPLE}] is past the ${MAX_PEOPLE} account ids the section may name`]);
  });

  it('reports every problem of a section at once', () => {
    assert.equal(read({ site: 7, projects: 'ENG', issueType: '', people: 'abc' }).problems.length, 4);
  });
});

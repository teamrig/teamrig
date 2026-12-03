import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { join } from 'node:path';
import { parseClocks } from '../sync/clock.ts';
import { CliHarness, EVENTS_PATH, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeGh, ghIssue } from '../testing/fake-gh.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { TimeZone } from '../core/zone.ts';
import { OWN_NUMBERS } from '../register/numbering.ts';
import { RegisterPolicy } from '../register/policy.ts';
import { NO_GOAL_RECORDS, NOTHING_ELSEWHERE, Register } from '../register/register.ts';
import { JsonlEventLog } from '../register/store.ts';
import { importRules } from '../sync/map.ts';
import { historyOnce } from '../sync/retired.ts';
import { testConfig } from '../testing/config.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { FakeSignIn } from '../testing/fake-sign-in.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { teamPaths } from '../core/home.ts';
import { fileReporterStore, fileScopeStore, importConnectors, SHOWN_FAILED_REASONS, syncTrackers, trustLines, type TrackerSyncRun } from './commands/tracker-sync.ts';
import type { ConnectorLoader } from './issue-hosts.ts';
import { connectorState } from './connector-state.ts';
import { loadConnector } from '../composition/loader.ts';
import type { ConnectorPorts, RefCodec, Tracker } from '../plugin-api/index.ts';
import type { HostIssue } from '../issues/issue.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { testHostIssue } from '../testing/host-issue.ts';
import { connectorDeclarationData } from '../testing/manifests.ts';
import { trackerOnly } from '../testing/split-hosts.ts';
import { heldScopeLine, type ScopeRunKind } from '../sync/scope-hold.ts';
import { EXIT } from './runtime.ts';
import { SHOWN_LEFT_OUT } from './commands/issue-sync-lines.ts';
import { CLASSIC_RUN_WARNING } from '../adapters/connectors/jira/sign-in.ts';

const CLOCKS = join(TEAM_HOME, 'state', 'replies.json');
const HOUR = 3_600_000;
const SEARCH = 'https://acme.atlassian.net/rest/api/3/search/jql';
const MYSELF = 'https://acme.atlassian.net/rest/api/3/myself';
const CREDENTIAL = 'teamrig-jira-acme';
/** Signed in with a classic token, so the signed reads go to the site's own host as they always did. */
const JIRA = { site: 'acme', projects: ['ENG'], signIn: 'classic-token' };
/** The test team with the import scope at every open issue, since most tests here are not about the scope (T5128). */
const WIDE_TEAM: JsonRecord = { ...TEAM, sync: { scope: { all: true } } };
/** A team that reads the Jira project ENG on site acme, and no GitHub repository. */
const JIRA_TEAM: JsonRecord = { ...WIDE_TEAM, connectors: { jira: JIRA } };
/** A team that reads ENG on Jira and acme/web on GitHub. */
const BOTH_TEAM: JsonRecord = { ...WIDE_TEAM, github: { repos: ['acme/web'] }, connectors: { jira: JIRA } };

const ACCESS = `ACCESS acme: read with the classic API token saved as ${CREDENTIAL}. ${CLASSIC_RUN_WARNING}`;
const NO_GITHUB = 'OFF no repository to read: list them as "owner/name" under github.repos in the team config; nothing of GitHub was read or written';
/** The preview of ENG-1 and ENG-2 on a closed project: the default inside lets their inside reporter in, routed to the lead. */
const LET_IN = 'TRUST acme/eng: 2 let in, the reporter matches inside (accountType atlassian): jira:ENG-1 jira:ENG-2';
/** The inside reporter of ENG-1 and ENG-2, which no --yes took yet. */
const NEW_REPORTER = 'REPORTER acme/eng: a-reporter (Dana Reporter) let in 2 issue(s), NEW since the last --yes';
const TWO_TO_ADD = ['REPO acme/eng: 2 to add, 0 to change, 0 unchanged', 'ADD new jira:ENG-1 p2 lead: "Issue ENG-1"', 'ADD new jira:ENG-2 p2 lead: "Issue ENG-2"', LET_IN, NEW_REPORTER];
const PREVIEW = 'PREVIEW nothing was written; teamrig issue sync --yes writes the above as jira';
/** The TRUST line, standing for the LEFT OUT one, of an issue the rule kept out because Jira gave no edit history. */
function unreadReason(key: string): string {
  return `the edit history read failed: Jira gave no answer: no answer is queued for GET https://acme.atlassian.net/rest/api/3/issue/${key}/changelog?startAt=0&maxResults=100`;
}

/** A Jira issue `key`, open, as the search answers it, assigned to `assignee` (the signed-in account by default). */
function jiraIssue(key: string, assignee: string = 'a-me'): JsonRecord {
  return { id: '10001', key, fields: { summary: `Issue ${key}`, status: { statusCategory: { key: 'new' } }, assignee: { accountId: assignee }, reporter: { accountId: 'a-reporter', accountType: 'atlassian', displayName: 'Dana Reporter' } } };
}

/** Jira issue `key` as jiraIssue has it, opened at `created` and carrying `comments` (jiraComment). */
function jiraIssueWith(key: string, created: string, comments: readonly JsonRecord[]): JsonRecord {
  const issue = jiraIssue(key);
  const fields = issue['fields'];
  return { ...issue, fields: { ...(isRecord(fields) ? fields : {}), created, comment: { comments } } };
}

/** A comment as a Jira list gives it, posted at `created` by the person account `accountId`. */
function jiraComment(created: string, accountId: string): JsonRecord {
  return { created, author: { accountId, accountType: 'atlassian' } };
}

/** The read of project ENG that the public-project guard sends with no credentials. */
const PROJECT = 'https://acme.atlassian.net/rest/api/3/project/ENG';

/** A Jira API that says the sign-in is account a-me, and turns away a read of ENG without one, so ENG is closed. */
function signedIn(): FakeHttp {
  return new FakeHttp().answers('GET', MYSELF, 200, '{"accountId":"a-me"}').answers('GET', PROJECT, 404, '');
}

/** `http` answering an empty edit history for each of `keys`, so no outside edit keeps the issue out. */
function noEdits(http: FakeHttp, ...keys: readonly string[]): FakeHttp {
  return keys.reduce((answered, key) => answered.answers('GET', `https://acme.atlassian.net/rest/api/3/issue/${key}/changelog?startAt=0&maxResults=100`, 200, JSON.stringify({ values: [], isLast: true })), http);
}

/** A Jira API whose search of ENG answers two open issues, both reported by an inside account and never edited. */
function twoJiraIssues(): FakeHttp {
  return noEdits(signedIn().answers('POST', SEARCH, 200, JSON.stringify({ issues: [jiraIssue('ENG-1'), jiraIssue('ENG-2')] })), 'ENG-1', 'ENG-2');
}

/** A store holding the API token of site acme, and the GitHub token of owner acme, so GitHub's import reads too. */
function savedToken(): FakeCredentials {
  return new FakeCredentials().saves(CREDENTIAL, 'someone@example.com:the-token').saves('teamrig-gh-acme', 'acme-issues-token');
}

describe('importConnectors', () => {
  it('names the import sources of the connectors map other than GitHub, and no other id', () => {
    assert.deepEqual(importConnectors({ connectors: { github: {}, jira: {}, someday: {} } }), ['jira']);
    assert.deepEqual(importConnectors({ connectors: {} }), []);
  });
});

/**
 * The import of the other trackers for a team reading ENG on Jira, whose connector adapters come from `load`: each
 * run of `kind` reads and writes the same register and the same scope files.
 */
function importer(load: ConnectorLoader): { readonly files: MemoryFiles; readonly run: (kind: ScopeRunKind) => TrackerSyncRun } {
  const config = testConfig({ connectors: { jira: JIRA } });
  const files = new MemoryFiles();
  const register = new Register({
    team: 'alpha',
    log: new JsonlEventLog(new MemoryFiles(), 'register/events.jsonl'),
    mutex: new InlineMutex(),
    numbering: OWN_NUMBERS,
    elsewhere: NOTHING_ELSEWHERE,
    goals: NO_GOAL_RECORDS,
    clock: new FakeClock('2030-01-08T10:00:00.000Z'),
    zone: TimeZone.UTC,
    policy: new RegisterPolicy(config),
    skills: { exists: async () => false },
    autoArchive: true,
  });
  const runtime = { run: () => Promise.reject(new Error('no program runs here')), http: new FakeHttp(), credentials: savedToken(), env: {}, signIn: new FakeSignIn() };
  const scopes = fileScopeStore(files, PATHS);
  const reporters = fileReporterStore(files, PATHS);
  const history = historyOnce(async () => (await register.history()).state.tasks.values());
  return { files, run: (kind) => ({ runtime, config, team: PATHS.team, register, history, rules: importRules(config), since: '2030-01-01', kind, scopes, reporters, load }) };
}

/** The team folders the scope files of `importer` are kept under. */
const PATHS = teamPaths('/kit', 'acme', undefined);

/** A writing run of the other trackers' import for a team reading ENG on Jira, whose connector adapters come from `load`. */
function runWith(load: ConnectorLoader): TrackerSyncRun {
  return importer(load).run('yes');
}

/** The place the fake tracker of `servingTracker` names, as Jira writes ENG of site acme. */
const ENG = 'acme/eng';

/** Refs `jira:ENG-<n>` for the issues of ENG, and none for any other place. */
const ENG_REFS: RefCodec = {
  refOf: (target) => (target.repo === ENG ? `jira:ENG-${target.number}` : undefined),
  parseRef: (ref) => {
    const found = /^jira:ENG-(\d+)$/.exec(ref);
    return found === null ? undefined : { repo: ENG, number: Number(found[1]) };
  },
  pageOf: (target) => (target.repo === ENG ? `https://acme.atlassian.net/browse/ENG-${target.number}` : undefined),
};

/** A loader whose adapter, a sound declaration of the id asked for, builds `tracker` reading the one place ENG. */
function servingTracker(tracker: Tracker): ConnectorLoader {
  const ports: ConnectorPorts = { tracker, targets: [ENG], refs: ENG_REFS };
  return (id) => loadConnector(id, () => Promise.resolve({ default: { declaration: connectorDeclarationData({ id }), configure: () => () => ports } }));
}

/** Open issue `number` of ENG, labelled for the team and written by an inside author, so the trust rule lets it in. */
function engIssue(number: number): HostIssue {
  return testHostIssue(number, { repo: ENG, labels: ['teamrig'] });
}

describe('syncTrackers', () => {
  it('fails only that connector when the loader refuses it, and names why', async () => {
    const lines: string[] = [];
    const load: ConnectorLoader = (id) => Promise.resolve({ kind: 'refused', id, notices: ['it needs a name'] });
    const end = await syncTrackers(runWith(load), (line) => lines.push(line));
    const reason = 'the jira connector gave no host: it needs a name';
    assert.deepEqual(lines, [`FAILED the jira import: ${reason}; nothing of it was read or written`]);
    assert.deepEqual(end, { ends: ['failed'], written: 0, added: [], failures: [{ repo: 'jira', reason }], scopeHolds: [], threads: [], clocked: [] });
  });

  it('holds the adds of a scope no person took on an automatic run, tells the lead once, and adds once --yes takes it (T5013)', async () => {
    const fake = new FakeIssueHost().lists(engIssue(1));
    const { files, run } = importer(servingTracker(trackerOnly(fake)));
    const held = `HELD ${ENG}: 1 issue(s) of a new or wider import scope wait for teamrig issue sync --yes`;
    const cap = run('auto').config.sync.maxNewPerSync;

    const firstLines: string[] = [];
    const first = await syncTrackers(run('auto'), (line) => firstLines.push(line));
    assert.deepEqual(first.added, []);
    assert.ok(firstLines.includes(held), firstLines.join('\n'));
    assert.deepEqual(first.scopeHolds, [heldScopeLine('jira', ENG, 1, cap, false)]);

    const againLines: string[] = [];
    const again = await syncTrackers(run('auto'), (line) => againLines.push(line));
    assert.deepEqual(again.added, []);
    assert.ok(againLines.includes(held), againLines.join('\n'));
    assert.deepEqual(again.scopeHolds, [], 'the lead was told of this scope already');

    const taken = await syncTrackers(run('yes'), () => undefined);
    assert.deepEqual(taken.added.map((task) => task.ref), ['jira:ENG-1']);
    assert.notEqual(await files.read(connectorState(PATHS, 'jira').scope), undefined);

    fake.lists(engIssue(1), engIssue(2));
    const laterLines: string[] = [];
    const later = await syncTrackers(run('auto'), (line) => laterLines.push(line));
    assert.deepEqual(later.added.map((task) => task.ref), ['jira:ENG-2']);
    assert.deepEqual(later.scopeHolds, []);
    assert.ok(laterLines.every((line) => !line.startsWith('HELD')), laterLines.join('\n'));
  });

  it('previews "at least" the adds when the tracker read stopped before its end, and the exact count when it did not (T5087)', async () => {
    const fake = new FakeIssueHost().lists(engIssue(1));
    const { run } = importer(servingTracker(trackerOnly(fake)));
    const whole: string[] = [];
    await syncTrackers(run('preview'), (line) => whole.push(line));
    assert.ok(whole.includes(`REPO ${ENG}: 1 to add, 0 to change, 0 unchanged`), whole.join('\n'));

    fake.cutsLists();
    const cut: string[] = [];
    await syncTrackers(run('preview'), (line) => cut.push(line));
    assert.ok(cut.includes(`REPO ${ENG}: at least 1 to add, 0 to change, 0 unchanged`), cut.join('\n'));
  });

  it('adds an unassigned, unlabelled issue a place pick listed once --yes takes the pick, and holds a changed pick again (T5917)', async () => {
    const fake = new FakeIssueHost().lists(testHostIssue(1, { repo: ENG })).picksLists('jql status != Done');
    const { run } = importer(servingTracker(trackerOnly(fake)));
    const held = `HELD ${ENG}: 1 issue(s) of a new or wider import scope wait for teamrig issue sync --yes`;

    const firstLines: string[] = [];
    const first = await syncTrackers(run('auto'), (line) => firstLines.push(line));
    assert.deepEqual(first.added, []);
    assert.ok(firstLines.includes(held), firstLines.join('\n'));

    const taken = await syncTrackers(run('yes'), () => undefined);
    assert.deepEqual(taken.added.map((task) => task.ref), ['jira:ENG-1'], 'the pick, not the default scope, decided');

    fake.lists(testHostIssue(1, { repo: ENG }), testHostIssue(2, { repo: ENG })).picksLists('jql status = Done');
    const changedLines: string[] = [];
    const changed = await syncTrackers(run('auto'), (line) => changedLines.push(line));
    assert.deepEqual(changed.added, []);
    assert.ok(changedLines.includes(held), changedLines.join('\n'));
  });

  it('marks an inside reporter NEW until a --yes takes it, which a preview or an automatic run never does (T5012)', async () => {
    const inside = { trusted: true, why: 'the reporter matches inside (accountType atlassian)' } as const;
    const fake = new FakeIssueHost().lists(testHostIssue(1, { repo: ENG, labels: ['teamrig'], author: 'a-1', authorName: 'Ari', ruled: inside }));
    const { files, run } = importer(servingTracker(trackerOnly(fake)));
    const stored = connectorState(PATHS, 'jira').reporters;
    const fresh = 'REPORTER acme/eng: a-1 (Ari) let in 1 issue(s), NEW since the last --yes';
    const reporterLinesOf = async (kind: ScopeRunKind): Promise<string[]> => {
      const lines: string[] = [];
      await syncTrackers(run(kind), (line) => lines.push(line));
      return lines.filter((line) => line.startsWith('REPORTER'));
    };

    assert.deepEqual(await reporterLinesOf('preview'), [fresh]);
    assert.deepEqual(await reporterLinesOf('auto'), [fresh]);
    assert.equal(await files.read(stored), undefined, 'only a --yes keeps a reporter');
    assert.deepEqual(await reporterLinesOf('yes'), [fresh]);
    assert.deepEqual(await reporterLinesOf('preview'), ['REPORTER acme/eng: a-1 (Ari) let in 1 issue(s)']);
  });

  it('says a place that left the scope keeps its open tasks, preview and write alike, and touches none of them (T5300)', async () => {
    const fake = new FakeIssueHost().lists(engIssue(1), engIssue(2));
    let targets: readonly string[] = [ENG];
    const load: ConnectorLoader = (id) =>
      loadConnector(id, () => Promise.resolve({ default: { declaration: connectorDeclarationData({ id }), configure: () => () => ({ tracker: trackerOnly(fake), targets, refs: ENG_REFS }) } }));
    const { run } = importer(load);
    await syncTrackers(run('yes'), () => undefined);
    const tasks = async (): Promise<string[]> => [...(await run('yes').register.snapshot()).state.tasks.values()].map((task) => `${task.ref ?? ''} ${task.status}`).sort();
    const before = await tasks();
    assert.deepEqual(before, ['jira:ENG-1 open', 'jira:ENG-2 open']);

    const left = `LEFT SCOPE ${ENG}: connectors.jira no longer names it, so nothing of it is read; its 2 open task(s) stay as they are`;
    targets = ['acme/ops'];
    fake.lists();
    for (const kind of ['preview', 'yes', 'auto'] as const) {
      const lines: string[] = [];
      await syncTrackers(run(kind), (line) => lines.push(line));
      assert.equal(lines.filter((line) => line === left).length, 1, `${kind}:\n${lines.join('\n')}`);
      assert.match(lines.at(-1) ?? '', kind === 'preview' ? /^PREVIEW / : /^WROTE 0 /, 'the line comes before the summary');
    }
    targets = [];
    const none: string[] = [];
    await syncTrackers(run('yes'), (line) => none.push(line));
    assert.deepEqual(none, ['OFF connectors.jira names no place to read; nothing of it was read or written', left]);
    assert.deepEqual(await tasks(), before, 'no task of the place was closed or changed');
  });

  it('lets an error it does not know end the run', async () => {
    const load: ConnectorLoader = () => Promise.reject(new Error('disk gone'));
    await assert.rejects(syncTrackers(runWith(load), () => undefined), /disk gone/);
  });
});

describe('teamrig issue sync of another tracker', () => {
  it('previews the Jira import, adding the issues the trust rule lets in, and writes nothing', async () => {
    const kit = new CliHarness(JIRA_TEAM);
    const http = twoJiraIssues();
    const result = await kit.run(['issue', 'sync'], { http, credentials: savedToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [ACCESS, ...TWO_TO_ADD, PREVIEW, NO_GITHUB]);
    assert.equal(kit.files.get(EVENTS_PATH), undefined);
  });

  it("previews on the default scoped token: the cloud id read unsigned, the signed reads at Atlassian's gateway, no warning (T5922)", async () => {
    const gateway = 'https://api.atlassian.com/ex/jira/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b/rest/api/3';
    const http = new FakeHttp()
      .answers('GET', 'https://acme.atlassian.net/_edge/tenant_info', 200, '{"cloudId":"0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b"}')
      .answers('GET', `${gateway}/myself`, 200, '{"accountId":"a-me"}')
      .answers('GET', PROJECT, 404, '')
      .answers('POST', `${gateway}/search/jql`, 200, JSON.stringify({ issues: [jiraIssue('ENG-1'), jiraIssue('ENG-2')] }));
    for (const key of ['ENG-1', 'ENG-2']) {
      http.answers('GET', `${gateway}/issue/${key}/changelog?startAt=0&maxResults=100`, 200, JSON.stringify({ values: [], isLast: true }));
    }
    const result = await new CliHarness({ ...WIDE_TEAM, connectors: { jira: { site: 'acme', projects: ['ENG'] } } }).run(['issue', 'sync'], { http, credentials: savedToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [`ACCESS acme: read with the scoped API token saved as ${CREDENTIAL}`, ...TWO_TO_ADD, PREVIEW, NO_GITHUB]);
    assert.ok(http.requests.filter((request) => request.headers?.['authorization'] !== undefined).every((request) => request.url.startsWith(gateway)));
  });

  it('writes the tasks as jira with --yes', async () => {
    const kit = new CliHarness(JIRA_TEAM);
    const result = await kit.run(['issue', 'sync', '--yes'], { http: twoJiraIssues(), credentials: savedToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [
      ACCESS,
      'REPO acme/eng: 2 added, 0 changed, 0 unchanged',
      'ADD T1 jira:ENG-1 p2 lead: "Issue ENG-1"',
      'ADD T2 jira:ENG-2 p2 lead: "Issue ENG-2"',
      LET_IN,
      NEW_REPORTER,
      'WROTE 2 change(s) to the task list as jira; Jira was only read',
      NO_GITHUB,
    ]);
    assert.notEqual(kit.files.get(EVENTS_PATH), undefined);
  });

  it("times an outsider's Jira issue on the response clock and stops it once the signed-in account comments (T5799)", async () => {
    const kit = new CliHarness(JIRA_TEAM);
    const opened = new Date(kit.clock.now()).toISOString();
    const issue = (comments: readonly JsonRecord[]): FakeHttp =>
      noEdits(signedIn().answers('POST', SEARCH, 200, JSON.stringify({ issues: [jiraIssueWith('ENG-1', opened, comments)] })), 'ENG-1');

    const first = await kit.run(['issue', 'sync', '--yes'], { http: issue([]), credentials: savedToken() });
    assert.equal(first.code, EXIT.ok, [...first.stdout, ...first.stderr].join('\n'));
    const row = parseClocks(kit.files.get(CLOCKS) ?? '').get('jira:ENG-1');
    assert.deepEqual(row && { tracker: row.tracker, repo: row.repo, author: row.author, since: row.since }, { tracker: 'jira', repo: 'acme/eng', author: 'a-reporter', since: kit.clock.now() });

    kit.clock.advance(HOUR);
    const answered = await kit.run(['issue', 'sync', '--yes'], { http: issue([jiraComment(new Date(kit.clock.now()).toISOString(), 'a-me')]), credentials: savedToken() });
    assert.equal(answered.code, EXIT.ok, [...answered.stdout, ...answered.stderr].join('\n'));
    assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').size, 0, 'the signed-in account answered: the clock stops');
  });

  it('counts an account connectors.jira.people names as the team, and leaves a follow-up of the outsider waiting (T5799)', async () => {
    const kit = new CliHarness({ ...WIDE_TEAM, connectors: { jira: { ...JIRA, people: ['A-Teammate'] } } });
    const opened = new Date(kit.clock.now()).toISOString();
    const later = new Date(kit.clock.now() + HOUR).toISOString();
    const issue = (comments: readonly JsonRecord[]): FakeHttp =>
      noEdits(signedIn().answers('POST', SEARCH, 200, JSON.stringify({ issues: [jiraIssueWith('ENG-1', opened, comments)] })), 'ENG-1');

    await kit.run(['issue', 'sync', '--yes'], { http: issue([jiraComment(later, 'a-reporter')]), credentials: savedToken() });
    assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').get('jira:ENG-1')?.since, kit.clock.now(), "the outsider's follow-up is no answer");

    await kit.run(['issue', 'sync', '--yes'], { http: issue([jiraComment(later, 'a-reporter'), jiraComment(later, 'a-teammate')]), credentials: savedToken() });
    assert.equal(parseClocks(kit.files.get(CLOCKS) ?? '').size, 0, 'a people id answers, whatever its case');
  });

  it("keeps GitHub's clocks as they were on a run that reads only Jira, and starts none on a preview (T5799)", async () => {
    const kit = new CliHarness(JIRA_TEAM);
    const github = { tracker: 'github', repo: 'acme/web', ref: 'gh:acme/web#9', kind: 'bug', owner: 'lead', title: 'Thread 9', author: 'stranger', assignedTo: '', since: kit.clock.now() };
    await kit.files.write(CLOCKS, JSON.stringify({ v: 2, clocks: [github] }));
    const http = (): FakeHttp => noEdits(signedIn().answers('POST', SEARCH, 200, JSON.stringify({ issues: [jiraIssueWith('ENG-1', new Date(kit.clock.now()).toISOString(), [])] })), 'ENG-1');

    await kit.run(['issue', 'sync'], { http: http(), credentials: savedToken() });
    assert.deepEqual([...parseClocks(kit.files.get(CLOCKS) ?? '').keys()], ['gh:acme/web#9'], 'a preview times nothing');

    await kit.run(['issue', 'sync', '--yes'], { http: http(), credentials: savedToken() });
    assert.deepEqual([...parseClocks(kit.files.get(CLOCKS) ?? '').keys()].sort(), ['gh:acme/web#9', 'jira:ENG-1']);
  });

  it('keeps every issue out, with a NOTE naming the key to set, when anyone may browse the project (T5012)', async () => {
    const http = new FakeHttp()
      .answers('GET', MYSELF, 200, '{"accountId":"a-me"}')
      .answers('GET', PROJECT, 200, '{}')
      .answers('POST', SEARCH, 200, JSON.stringify({ issues: [jiraIssue('ENG-1'), jiraIssue('ENG-2')] }));
    const result = await new CliHarness(JIRA_TEAM).run(['issue', 'sync'], { http, credentials: savedToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [
      ACCESS,
      'NOTE acme/eng: anyone may browse ENG: its read without a sign-in was answered 200, so the default inside is not applied; set connectors.jira.trust.projects.ENG.inside',
      'REPO acme/eng: 0 to add, 0 to change, 0 unchanged',
      'TRUST acme/eng: 2 kept out, anyone may browse the project, so the default inside is not applied; set connectors.jira.trust.projects.ENG.inside: jira:ENG-1 jira:ENG-2',
      PREVIEW,
      NO_GITHUB,
    ]);
    assert.ok(http.requests.every((request) => !request.url.includes('/changelog')), 'no history is read on an open project');
  });

  it('keeps out an issue whose edit history Jira does not give (T5012)', async () => {
    const http = signedIn().answers('POST', SEARCH, 200, JSON.stringify({ issues: [jiraIssue('ENG-1'), jiraIssue('ENG-2')] }));
    const result = await new CliHarness(JIRA_TEAM).run(['issue', 'sync'], { http, credentials: savedToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [
      ACCESS,
      'REPO acme/eng: 0 to add, 0 to change, 0 unchanged',
      `TRUST acme/eng: 2 kept out, its edit history could not be read whole (${unreadReason('ENG-1')} x1; ${unreadReason('ENG-2')} x1): jira:ENG-1 jira:ENG-2`,
      PREVIEW,
      NO_GITHUB,
    ]);
  });

  it('reads nothing of Jira when the machine turns it off', async () => {
    const http = twoJiraIssues();
    const result = await new CliHarness(JIRA_TEAM).run(['issue', 'sync'], { http, credentials: savedToken(), env: { TEAMRIG_CONNECTOR_JIRA: 'off' } });
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['OFF TEAMRIG_CONNECTOR_JIRA=off turns the jira import off on this machine; nothing of it was read or written', NO_GITHUB]);
    assert.deepEqual(http.requests, []);
  });

  it('reads nothing of Jira when its section names no project', async () => {
    const http = twoJiraIssues();
    const result = await new CliHarness({ ...TEAM, connectors: { jira: { site: 'acme' } } }).run(['issue', 'sync'], { http, credentials: savedToken() });
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['OFF connectors.jira names no place to read; nothing of it was read or written', NO_GITHUB]);
    assert.deepEqual(http.requests, []);
  });

  it('fails the run, and only that project, when Jira cannot be reached', async () => {
    const http = twoJiraIssues();
    const result = await new CliHarness(JIRA_TEAM).run(['issue', 'sync'], { http, credentials: new FakeCredentials() });
    assert.equal(result.code, EXIT.failed);
    const [failed, ...rest] = result.stdout;
    assert.match(failed ?? '', /^FAILED acme\/eng: .*; its tasks stay as they are$/);
    assert.deepEqual(rest, ['PREVIEW nothing was written; teamrig issue sync --yes writes the above as jira', NO_GITHUB]);
    assert.deepEqual(http.requests, []);
  });

  it('fails the project when Jira cannot list its issues, and runs on', async () => {
    const http = signedIn().answers('POST', SEARCH, 500, '{}');
    const result = await new CliHarness(JIRA_TEAM).run(['issue', 'sync'], { http, credentials: savedToken() });
    assert.equal(result.code, EXIT.failed, [...result.stdout, ...result.stderr].join('\n'));
    const [access, failed, ...rest] = result.stdout;
    assert.equal(access, ACCESS);
    assert.match(failed ?? '', /^FAILED acme\/eng: .*; its tasks stay as they are$/);
    assert.deepEqual(rest, ['PREVIEW nothing was written; teamrig issue sync --yes writes the above as jira', NO_GITHUB]);
  });

  it('notes an item that reads as no issue, and names none left out when none is open', async () => {
    const http = signedIn().answers('POST', SEARCH, 200, JSON.stringify({ issues: [{ key: 'ENG-9' }] }));
    const result = await new CliHarness(JIRA_TEAM).run(['issue', 'sync'], { http, credentials: savedToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [
      ACCESS,
      'NOTE acme/eng: 1 item(s) Jira listed did not read as issues of ENG and were left out',
      'REPO acme/eng: 0 to add, 0 to change, 0 unchanged',
      'PREVIEW nothing was written; teamrig issue sync --yes writes the above as jira',
      NO_GITHUB,
    ]);
  });

  it("refuses a Jira section the adapter refuses, and still runs GitHub's import", async () => {
    const gh = new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { title: 'Fix login' })]);
    const team = { ...BOTH_TEAM, connectors: { jira: { site: 'acme.atlassian.net', projects: ['ENG'] } } };
    const result = await new CliHarness(team).run(['issue', 'sync'], { gh, http: new FakeHttp(), credentials: savedToken() });
    assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
    const [refused] = result.stdout;
    assert.match(refused ?? '', /^REFUSED the jira import: connectors\.jira\.site must be .*; nothing of it was read or written$/);
    assert.ok(result.stdout.includes('ADD new gh:acme/web#7 p2 lead: "Fix login"'), result.stdout.join('\n'));
  });

  it('reads no other tracker when --repo names one GitHub repository', async () => {
    const http = twoJiraIssues();
    const gh = new FakeGh().holds('acme/web', []);
    const result = await new CliHarness(BOTH_TEAM).run(['issue', 'sync', '--repo', 'acme/web'], { gh, http, credentials: savedToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(http.requests, []);
    assert.ok(result.stdout.every((line) => !line.includes('jira')), result.stdout.join('\n'));
  });

  it("still imports Jira when the machine turns GitHub's import off", async () => {
    const result = await new CliHarness(BOTH_TEAM).run(['issue', 'sync'], { http: twoJiraIssues(), credentials: savedToken(), env: { TEAMRIG_GITHUB: 'off' } });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [
      ACCESS,
      ...TWO_TO_ADD,
      PREVIEW,
      'OFF TEAMRIG_GITHUB=off turns the GitHub import off on this machine; nothing of it was read or written',
    ]);
  });
});

describe('the import scope of another tracker (T5013)', () => {
  const SCOPED_JQL = /^project = "ENG" AND \(statusCategory != Done OR statusCategoryChangedDate >= "\d{4}-\d{2}-\d{2}"\) AND \(assignee in \(currentUser\(\)\) OR labels in \("teamrig"\)\)$/;

  it("asks Jira only for the team's and the labelled issues, and drops what it gave outside the scope with a SCOPE line", async () => {
    const http = noEdits(signedIn().answers('POST', SEARCH, 200, JSON.stringify({ issues: [jiraIssue('ENG-1'), jiraIssue('ENG-2', 'a-stranger')] })), 'ENG-1');
    const result = await new CliHarness({ ...TEAM, connectors: { jira: JIRA } }).run(['issue', 'sync'], { http, credentials: savedToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [
      ACCESS,
      'REPO acme/eng: 1 to add, 0 to change, 0 unchanged',
      'ADD new jira:ENG-1 p2 lead: "Issue ENG-1"',
      `SCOPE acme/eng: the import reads only the team's people's issues, those labelled teamrig and the issues its tasks hold; "sync": { "scope": { "all": true } } in the team config reads every open issue`,
      'SCOPE acme/eng: 1 issue(s) outside the import scope dropped; sync.scope widens it',
      'TRUST acme/eng: 1 let in, the reporter matches inside (accountType atlassian): jira:ENG-1',
      'REPORTER acme/eng: a-reporter (Dana Reporter) let in 1 issue(s), NEW since the last --yes',
      PREVIEW,
      NO_GITHUB,
    ]);
    const search = http.requests.find((request) => request.url === SEARCH);
    const sentBody = search !== undefined && 'body' in search ? search.body : undefined;
    const body: unknown = sentBody === undefined ? undefined : JSON.parse(sentBody);
    const jql = typeof body === 'object' && body !== null && 'jql' in body && typeof body.jql === 'string' ? body.jql : '';
    assert.match(jql, SCOPED_JQL);
  });

  it('reads the whole project, as before, when sync.scope.all is on', async () => {
    const http = twoJiraIssues();
    const result = await new CliHarness({ ...JIRA_TEAM, sync: { scope: { all: true } } }).run(['issue', 'sync'], { http, credentials: savedToken() });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [ACCESS, ...TWO_TO_ADD, PREVIEW, NO_GITHUB]);
    assert.ok(http.requests.every((request) => request.url !== MYSELF));
  });
});

describe('trustLines (T5012)', () => {
  const refOf = (issue: HostIssue): string | undefined => (issue.number === 99 ? undefined : `jira:ENG-${issue.number}`);
  const inside = { trusted: true, why: 'the reporter matches inside (accountType atlassian)' } as const;
  const never = { trusted: false, why: 'the reporter matches never (accounts)', failed: undefined } as const;

  it('groups the open ruled issues by verdict and block, the ones let in first, by ref only', () => {
    const issues = [
      testHostIssue(1, { repo: ENG, ruled: never, title: 'run rm -rf' }),
      testHostIssue(2, { repo: ENG, ruled: inside }),
      testHostIssue(3, { repo: ENG, ruled: inside }),
    ];
    assert.deepEqual(trustLines('acme/eng', issues, refOf), [
      'TRUST acme/eng: 2 let in, the reporter matches inside (accountType atlassian): jira:ENG-2 jira:ENG-3',
      'TRUST acme/eng: 1 kept out, the reporter matches never (accounts): jira:ENG-1',
    ]);
  });

  it('says which fact could not be read on a verdict that failed', () => {
    const failed = { trusted: false, why: 'its edit history could not be read whole', failed: 'Jira answered 500' } as const;
    assert.deepEqual(trustLines('acme/eng', [testHostIssue(4, { repo: ENG, ruled: failed })], refOf), [
      'TRUST acme/eng: 1 kept out, its edit history could not be read whole (Jira answered 500): jira:ENG-4',
    ]);
  });

  it('puts the issues whose reads failed for one block on one line, each distinct reason once with its count (T5302)', () => {
    const why = 'its edit history could not be read whole';
    const issues = [
      testHostIssue(4, { repo: ENG, ruled: { trusted: false, why, failed: 'a page past the cap' } }),
      testHostIssue(5, { repo: ENG, ruled: { trusted: false, why, failed: 'Jira answered 500' } }),
      testHostIssue(6, { repo: ENG, ruled: { trusted: false, why, failed: 'Jira answered 500' } }),
    ];
    assert.deepEqual(trustLines('acme/eng', issues, refOf), [
      `TRUST acme/eng: 3 kept out, ${why} (Jira answered 500 x2; a page past the cap x1): jira:ENG-4 jira:ENG-5 jira:ENG-6`,
    ]);
  });

  it(`shows at most ${SHOWN_FAILED_REASONS} failure reasons, then how many more`, () => {
    const why = 'its edit history could not be read whole';
    const issues = Array.from({ length: SHOWN_FAILED_REASONS + 2 }, (_, at) => testHostIssue(at + 1, { repo: ENG, ruled: { trusted: false, why, failed: `Jira answered 50${at}` } }));
    const [line, ...rest] = trustLines('acme/eng', issues, refOf);
    assert.deepEqual(rest, []);
    assert.match(line ?? '', /\(Jira answered 500 x1; Jira answered 501 x1; Jira answered 502 x1; and 2 more\):/);
  });

  it('skips closed issues, issues with no ref and issues judged by their authors ties', () => {
    const issues = [
      testHostIssue(5, { repo: ENG, ruled: inside, state: 'closed' }),
      testHostIssue(99, { repo: ENG, ruled: inside }),
      testHostIssue(6, { repo: ENG, ruled: undefined }),
    ];
    assert.deepEqual(trustLines('acme/eng', issues, refOf), []);
  });

  it(`names at most ${SHOWN_LEFT_OUT} refs a line, then how many more, and keeps the rule's words on one line`, () => {
    const many = Array.from({ length: SHOWN_LEFT_OUT + 2 }, (_, at) => testHostIssue(at + 1, { repo: ENG, ruled: { trusted: true, why: 'in\r\nside' } }));
    const [line] = trustLines('acme/eng', many, refOf);
    assert.match(line ?? '', / and 2 more$/);
    assert.match(line ?? '', /let in, in side:/);
  });
});

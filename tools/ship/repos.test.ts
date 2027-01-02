import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { testSystems } from '../ci/change-kind.ts';
import { type Job, evaluate, plannedOut, verdictOf } from './github.ts';
import { parseProfiles, profileFor, readProfiles, repoSlugs, slugOf } from './repos.ts';
import { DIST } from './ship-commits.ts';
import { TEAMRIG_RELEASE_MANIFEST, TEAMRIG_VERSION_FILES } from './version-bump.ts';

const LOCAL = '"local":{"runner":"tools/ci/local.ts"}';

test('reads each repo\'s main branch, gate and check lists, looked up without regard to case', () => {
  const profiles = parseProfiles(`{"Owner/Repo":{"main":"main","gate":"ci","checks":["a","b"]}}`);
  assert.deepEqual(profileFor(profiles, 'owner/repo'), { slug: 'Owner/Repo', main: 'main', gate: 'ci', checks: ['a', 'b'], summary: null, local: { runner: null }, regenerated: [], flaky: [], conditional: [], scans: [], aliases: [], mergeChecks: 'full', pullSections: [], release: null, queue: false, checkMinutes: 30 });
  const local = parseProfiles(`{"Owner/Local":{"main":"main","gate":"local","checks":[],${LOCAL}}}`);
  assert.deepEqual(profileFor(local, 'Owner/Local').local, { runner: 'tools/ci/local.ts' });
});

test('a repo with no entry, or a gate with nothing to check, cannot merge', () => {
  const profiles = parseProfiles(`{"Owner/Empty":{"main":"main","gate":"ci","checks":[],${LOCAL}},"Owner/NoLocal":{"main":"main","gate":"local","checks":["a"]}}`);
  assert.throws(() => profileFor(profiles, 'Owner/Other'), /no check list for Owner\/Other: add it to repos\.json/);
  assert.throws(() => profileFor(profiles, 'Owner/Empty'), /lists no checks in repos\.json/);
  assert.throws(() => profileFor(profiles, 'Owner/NoLocal'), /names no local runner in repos\.json/);
});

test('refuses an entry with no main, a blank or non-text check, or a check listed twice', () => {
  assert.throws(() => parseProfiles('[]'), /expected \{ "<owner>\/<repo>"/);
  assert.throws(() => parseProfiles('{"O/R":{"gate":"ci","checks":["a"]}}'), /O\/R needs "main"/);
  assert.throws(() => parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a",""]}}'), /O\/R needs "main" and a "checks" list/);
  assert.throws(() => parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a",3]}}'), /O\/R needs "main" and a "checks" list/);
  assert.throws(() => parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a","a"]}}'), /O\/R lists a check twice/);
});

test('reads the sections a pull request note must hold, and refuses a list that is not distinct names', () => {
  assert.deepEqual(profileFor(parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a"],"pullSections":["Reach"]}}'), 'O/R').pullSections, ['Reach']);
  for (const sections of ['"Reach"', '[""]', '["Reach","Reach"]', '[3]']) {
    assert.throws(() => parseProfiles(`{"O/R":{"main":"main","gate":"ci","checks":["a"],"pullSections":${sections}}}`), /O\/R "pullSections" needs a list of distinct section names/, sections);
  }
  assert.deepEqual(readProfiles().get('generala6/teamrig')?.pullSections, ['Reach', 'Risks']);
});

test('reads the release pull request\'s branch and changelog, none when not listed, and refuses a bad branch or a path outside the repo (T4645)', () => {
  const release = (value: string): string => `{"O/R":{"main":"main","gate":"ci","checks":["a"],"release":${value}}}`;
  assert.deepEqual(profileFor(parseProfiles(release('{"head":"release-please--main","changelog":"CHANGELOG.md"}')), 'O/R').release, { head: 'release-please--main', changelog: 'CHANGELOG.md', queue: false });
  assert.equal(profileFor(parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a"]}}'), 'O/R').release, null);
  for (const value of ['"x"', '{"head":"r"}', '{"changelog":"C.md"}', '{"head":"r b","changelog":"C.md"}', '{"head":"r","changelog":"/C.md"}', '{"head":"r","changelog":"../C.md"}', '{"head":"","changelog":"C.md"}']) {
    assert.throws(() => parseProfiles(release(value)), /O\/R "release" needs a "head" branch name and a "changelog" path inside the repo/, value);
  }
});

test('reads whether the release pull request lands through the merge queue, false when not listed, and refuses another value or true without the ci gate (T5853)', () => {
  const release = (gate: string, queue: string): string => `{"O/R":{"main":"main","gate":"${gate}","checks":["a"],${LOCAL},"release":{"head":"r","changelog":"C.md"${queue}}}}`;
  assert.equal(profileFor(parseProfiles(release('ci', '')), 'O/R').release?.queue, false);
  assert.equal(profileFor(parseProfiles(release('ci', ',"queue":false')), 'O/R').release?.queue, false);
  assert.equal(profileFor(parseProfiles(release('ci', ',"queue":true')), 'O/R').release?.queue, true);
  // The release pull request's queue is its own: the repo's own pull requests still merge directly.
  assert.equal(profileFor(parseProfiles(release('ci', ',"queue":true')), 'O/R').queue, false);
  for (const value of ['"true"', '1', 'null', '[true]']) {
    assert.throws(() => parseProfiles(release('ci', `,"queue":${value}`)), /O\/R "release" "queue" is true \(the release pull request lands through GitHub's merge queue\) or false/, value);
  }
  assert.throws(() => parseProfiles(release('local', ',"queue":true')), /O\/R "release" "queue": true needs the "ci" gate/);
});

test('the shipped repos.json names teamrig\'s release-please pull request branch and its CHANGELOG (T4645)', () => {
  // release-please names its branch release-please--branches--<main>--components--<component>.
  const config = readFileSync(new URL('../../release-please-config.json', import.meta.url), 'utf8');
  const component = /"component":\s*"([^"]+)"/.exec(config)?.[1];
  const changelog = /"changelog-path":\s*"([^"]+)"/.exec(config)?.[1];
  assert.deepEqual(readProfiles().get('teamrig/teamrig')?.release, { head: `release-please--branches--main--components--${component ?? ''}`, changelog, queue: true });
});

test('the shipped repos.json lands teamrig\'s release pull request through the merge queue main\'s ruleset holds (T5853)', () => {
  // main's merge_queue rule lets the admin's direct merge of an own pull request pass, but refuses the direct merge
  // of the release tool's bot-pushed pull request, so that one must enqueue.
  const ruleset = readFileSync(new URL('../../.github/rulesets/main.json', import.meta.url), 'utf8');
  assert.match(ruleset, /"type": "merge_queue"/);
  assert.equal(readProfiles().get('teamrig/teamrig')?.release?.queue, true);
});

test('the shipped repos.json names teamrig-pane\'s release-please branch, from its component teamrig-ui, and its CHANGELOG (T4821, T6601)', () => {
  // The pane's release-please-config.json lives in its own repo: component teamrig-ui since the plugin's rename,
  // changelog-path CHANGELOG.md.
  assert.deepEqual(readProfiles().get('teamrig/ui')?.release, { head: 'release-please--branches--main--components--teamrig-ui', changelog: 'CHANGELOG.md', queue: false });
});

test('refuses a missing or unknown gate', () => {
  assert.throws(() => parseProfiles('{"O/R":{"main":"main","checks":["a"]}}'), /O\/R needs a "gate": "ci" \(GitHub checks\) or "local"/);
  assert.throws(() => parseProfiles('{"O/R":{"main":"main","gate":"both","checks":["a"]}}'), /O\/R needs a "gate"/);
});

test('refuses a "local" entry that names no runner path', () => {
  const entry = (local: string): string => `{"O/R":{"main":"main","gate":"local","checks":[],"local":${local}}}`;
  for (const local of ['[]', '{}', '{"runner":""}', '{"runner":" "}', '{"runner":3}']) {
    assert.throws(() => parseProfiles(entry(local)), /O\/R "local" needs a "runner": the path of the repo's local CI runner/, local);
  }
});

test('reads the regenerated paths a reship writes again, and refuses a path outside the repo or listed twice', () => {
  const entry = (regenerated: string): string => `{"O/R":{"main":"main","gate":"ci","checks":["a"],"regenerated":${regenerated}}}`;
  assert.deepEqual(profileFor(parseProfiles(entry('["dist/","plugin.json"]')), 'O/R').regenerated, ['dist/', 'plugin.json']);
  for (const regenerated of ['"dist/"', '[3]', '[""]', '["/dist/"]', '["a/../b"]']) {
    assert.throws(() => parseProfiles(entry(regenerated)), /O\/R "regenerated" needs a list of paths inside the repo \(a folder ends in \/\)/, regenerated);
  }
  assert.throws(() => parseProfiles(entry('["dist/","dist/"]')), /O\/R lists a regenerated path twice/);
});

test('reads the summary check, and refuses one that is blank or not among the checks', () => {
  const entry = (summary: string): string => `{"O/R":{"main":"main","gate":"ci","checks":["a","all"],"summary":${summary}}}`;
  assert.equal(profileFor(parseProfiles(entry('"all"')), 'O/R').summary, 'all');
  for (const summary of ['"b"', '""', '3', '["all"]']) {
    assert.throws(() => parseProfiles(entry(summary)), /O\/R "summary" needs the name of one of its "checks"/, summary);
  }
});

test('reads what a merge checks locally, full when not listed, and refuses another value or "changed" without the ci gate (T3414)', () => {
  const entry = (gate: string, mergeChecks: string): string => `{"O/R":{"main":"main","gate":"${gate}","checks":["a"],${LOCAL},"mergeChecks":${mergeChecks}}}`;
  assert.equal(profileFor(parseProfiles(`{"O/R":{"main":"main","gate":"ci","checks":["a"]}}`), 'O/R').mergeChecks, 'full');
  assert.equal(profileFor(parseProfiles(entry('ci', '"full"')), 'O/R').mergeChecks, 'full');
  assert.equal(profileFor(parseProfiles(entry('ci', '"changed"')), 'O/R').mergeChecks, 'changed');
  for (const value of ['"some"', '""', 'true', '["changed"]']) {
    assert.throws(() => parseProfiles(entry('ci', value)), /O\/R "mergeChecks" is "full" \(the whole suite\) or "changed"/, value);
  }
  assert.throws(() => parseProfiles(entry('local', '"changed"')), /O\/R "mergeChecks": "changed" needs the "ci" gate/);
});

test('reads whether main merges through GitHub\'s merge queue, false when not listed, and refuses another value or true without the ci gate (T3386)', () => {
  const entry = (gate: string, queue: string): string => `{"O/R":{"main":"main","gate":"${gate}","checks":["a"],${LOCAL},"queue":${queue}}}`;
  assert.equal(profileFor(parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a"]}}'), 'O/R').queue, false);
  assert.equal(profileFor(parseProfiles(entry('ci', 'false')), 'O/R').queue, false);
  assert.equal(profileFor(parseProfiles(entry('ci', 'true')), 'O/R').queue, true);
  for (const value of ['"true"', '1', 'null', '[true]']) {
    assert.throws(() => parseProfiles(entry('ci', value)), /O\/R "queue" is true \(main merges through GitHub's merge queue\) or false/, value);
  }
  assert.throws(() => parseProfiles(entry('local', 'true')), /O\/R "queue": true needs the "ci" gate/);
});

test('the shipped repos.json merges no repo through the merge queue while main\'s review rule wants a last-push approval only the direct merge bypasses (T3386, T5745)', () => {
  // main review asks for an approval by someone other than the last pusher, and an own pull request has none. The
  // direct merge call honours the admin role's pull_request bypass; GitHub's enqueue does not, so queue: true refused
  // every own merge ("New changes require approval from someone other than the last pusher", T5745).
  const review = pullRequestRuleOf('main-review.json');
  assert.equal(review.lastPushApproval, true, 'main review wants a last-push approval');
  assert.equal(review.pullRequestBypass, true, 'main review lets an actor bypass it on the direct merge');
  const profiles = readProfiles();
  for (const slug of repoSlugs(profiles)) assert.equal(profileFor(profiles, slug).queue, false, slug);
});

test('the shipped repos.json keeps every repo\'s merge on the whole local suite until its main requires CI (T3414); teamrig\'s does, so its merge runs the changed checks (#1464)', () => {
  const profiles = readProfiles();
  // This repository's main requires CI (.github/rulesets/main-checks.json), so a second full local run at merge only repeats it.
  assert.ok(rulesetRequiredChecks().length > 0, 'teamrig\'s main requires CI');
  for (const slug of repoSlugs(profiles)) assert.equal(profileFor(profiles, slug).mergeChecks, slug === 'teamrig/teamrig' ? 'changed' : 'full', slug);
});

test('the shipped repos.json names each repo\'s every-check-passed job its summary', () => {
  const profiles = readProfiles();
  for (const slug of ['teamrig/teamrig', 'teamrig/ui']) assert.equal(profileFor(profiles, slug).summary, 'every check passed', slug);
});

test('the shipped repos.json calls regenerated exactly the dist, the version files and the release manifest a ship writes again', () => {
  const profiles = readProfiles();
  assert.deepEqual(profileFor(profiles, 'teamrig/teamrig').regenerated, [`${DIST}/`, ...[...TEAMRIG_VERSION_FILES, TEAMRIG_RELEASE_MANIFEST].map(file => file.path)]);
  // The pane's release raises teamrig-ui's manifest and that of the teamrig-pane copy beside it.
  assert.deepEqual(profileFor(profiles, 'teamrig/ui').regenerated, ['plugins/teamrig-ui/.claude-plugin/plugin.json', 'plugins/teamrig-pane/.claude-plugin/plugin.json', TEAMRIG_RELEASE_MANIFEST.path]);
});

/** The rulesets that guard main, each one's file under .github/rulesets. */
const MAIN_RULESETS = ['main.json', 'main-checks.json', 'main-review.json'];

/** The status checks main's rulesets require before GitHub accepts a merge, whichever ruleset holds them (T4916). */
function rulesetRequiredChecks(): string[] {
  return MAIN_RULESETS.flatMap(file => requiredChecksOf(file));
}

/** Whether a ruleset file's pull_request rule wants a last-push approval, and whether an actor bypasses it on a pull request. */
function pullRequestRuleOf(file: string): { lastPushApproval: boolean; pullRequestBypass: boolean } {
  const ruleset: unknown = JSON.parse(readFileSync(new URL(`../../.github/rulesets/${file}`, import.meta.url), 'utf8'));
  assert.ok(typeof ruleset === 'object' && ruleset !== null && 'rules' in ruleset && Array.isArray(ruleset.rules));
  let lastPushApproval = false;
  for (const rule of ruleset.rules) {
    if (typeof rule !== 'object' || rule === null || !('type' in rule) || rule.type !== 'pull_request') continue;
    if ('parameters' in rule && typeof rule.parameters === 'object' && rule.parameters !== null && 'require_last_push_approval' in rule.parameters) {
      lastPushApproval = rule.parameters.require_last_push_approval === true;
    }
  }
  const actors: unknown = 'bypass_actors' in ruleset ? ruleset.bypass_actors : [];
  const pullRequestBypass = Array.isArray(actors) && actors.some(actor => typeof actor === 'object' && actor !== null && 'bypass_mode' in actor && actor.bypass_mode === 'pull_request');
  return { lastPushApproval, pullRequestBypass };
}

function requiredChecksOf(file: string): string[] {
  const ruleset: unknown = JSON.parse(readFileSync(new URL(`../../.github/rulesets/${file}`, import.meta.url), 'utf8'));
  assert.ok(typeof ruleset === 'object' && ruleset !== null && 'rules' in ruleset && Array.isArray(ruleset.rules));
  const contexts: string[] = [];
  for (const rule of ruleset.rules) {
    if (typeof rule !== 'object' || rule === null || !('parameters' in rule)) continue;
    const parameters: unknown = rule.parameters;
    if (typeof parameters !== 'object' || parameters === null || !('required_status_checks' in parameters) || !Array.isArray(parameters.required_status_checks)) continue;
    for (const check of parameters.required_status_checks) {
      if (typeof check === 'object' && check !== null && 'context' in check && typeof check.context === 'string') contexts.push(check.context);
    }
  }
  return contexts;
}

test('the shipped repos.json waits on GitHub for every check main\'s ruleset requires, so a merge is never refused while CI runs', () => {
  const required = rulesetRequiredChecks();
  assert.ok(required.length > 0, 'the ruleset requires a status check');
  for (const slug of ['teamrig/teamrig', 'teamrig/ui']) {
    const profile = profileFor(readProfiles(), slug);
    assert.equal(profile.gate, 'ci', slug);
    for (const check of required) assert.ok(profile.checks.includes(check), `${slug} waits for ${check}`);
  }
});

test('finds the GitHub slug in an SSH or HTTPS remote', () => {
  assert.equal(slugOf('git@github.com:teamrig/teamrig.git'), 'teamrig/teamrig');
  assert.equal(slugOf('https://github.com/teamrig/ui'), 'teamrig/ui');
  assert.equal(slugOf('https://github.com/Owner/repo.js.git/\n'), 'Owner/repo.js');
  assert.throws(() => slugOf('git@example.com:Owner/repo.git'), /is not a GitHub remote/);
});

test('the shipped repos.json still lists every job a teamrig pull request runs, for when its CI is back', () => {
  const teamrig = profileFor(readProfiles(), 'teamrig/teamrig');
  assert.equal(teamrig.main, 'main');
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const jobs = [...workflow.matchAll(/^ {4}name: (.+)$/gm)].map(match => match[1] ?? '').filter(name => !name.includes('${{'));
  assert.ok(jobs.includes('commit size rule'), jobs.join(', '));
  for (const job of jobs) assert.ok(teamrig.checks.includes(job), `ci.yml job "${job}" is missing from repos.json, so a CI merge would not wait for it`);
  const tests = teamrig.checks.filter(check => check.startsWith('test ('));
  // tools/ci/ci-workflow.test.ts derives these names from ci.yml's matrix, its parts and excludes (T5030).
  assert.deepEqual(tests, [
    'test (ubuntu-latest, node 22)',
    'test (windows-latest, node 22, 1/2)',
    'test (windows-latest, node 22, 2/2)',
    'test (windows-latest, node 22, checks)',
    'test (windows-latest, node 22, kit)',
    'test (macos-latest, node 22)',
  ]);
  assert.match(workflow, /^ {8}os: \$\{\{ fromJSON\(needs\.changes\.outputs\.systems\) \}\}$/m, 'the matrix runs the systems change-kind-cli.ts names');
  const leftOut = tests.filter(name => !testSystems('docs').some(os => name.startsWith(`test (${os},`)));
  assert.deepEqual(teamrig.conditional, leftOut, 'a docs run leaves these legs out, so a merge must not wait for them once the summary passed');
  assert.equal(teamrig.checks.length, jobs.length + tests.length);
});

test('neither repo waits for a plugin version gate, as each release pull request raises the version; the pane waits for its commit subject gate (T4678)', () => {
  const profiles = readProfiles();
  for (const slug of ['teamrig/teamrig', 'teamrig/ui']) {
    assert.ok(!profileFor(profiles, slug).checks.includes('plugin version gate'), slug);
  }
  assert.ok(profileFor(profiles, 'teamrig/ui').checks.includes('commit subject gate'));
});

test('both repos keep their own local CI runner, which a ship runs before it pushes', () => {
  const profiles = readProfiles();
  for (const slug of ['teamrig/teamrig', 'teamrig/ui']) {
    assert.deepEqual(profileFor(profiles, slug).local, { runner: 'tools/ci/local.ts' }, slug);
  }
});

test('reads the flaky checks, and refuses one not among the checks, the summary, a blank or a repeat (T2988)', () => {
  const entry = (flaky: string): string => `{"O/R":{"main":"main","gate":"ci","checks":["a","t","all"],"summary":"all","flaky":${flaky}}}`;
  assert.deepEqual(profileFor(parseProfiles(entry('["t"]')), 'O/R').flaky, ['t']);
  assert.deepEqual(profileFor(parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a"]}}'), 'O/R').flaky, []);
  for (const flaky of ['["b"]', '["all"]', '[""]', '"t"']) {
    assert.throws(() => parseProfiles(entry(flaky)), /O\/R "flaky" needs a list of its "checks", the summary apart/, flaky);
  }
  assert.throws(() => parseProfiles(entry('["t","t"]')), /O\/R lists a flaky check twice/);
});

test('the shipped repos.json re-runs only teamrig\'s test legs once as flaky (T2532, T2988)', () => {
  const profiles = readProfiles();
  assert.deepEqual(profileFor(profiles, 'teamrig/teamrig').flaky, [
    'test (ubuntu-latest, node 22)',
    'test (windows-latest, node 22, 1/2)',
    'test (windows-latest, node 22, 2/2)',
    'test (windows-latest, node 22, checks)',
    'test (windows-latest, node 22, kit)',
    'test (macos-latest, node 22)',
  ]);
  assert.deepEqual(profileFor(profiles, 'teamrig/ui').flaky, []);
});

test('reads the conditional checks, and refuses them without a summary, or one not among the checks, the summary, a blank or a repeat (T4617)', () => {
  const entry = (conditional: string, summary = '"all"'): string => `{"O/R":{"main":"main","gate":"ci","checks":["a","t","all"],"summary":${summary},"conditional":${conditional}}}`;
  assert.deepEqual(profileFor(parseProfiles(entry('["t"]')), 'O/R').conditional, ['t']);
  assert.deepEqual(profileFor(parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a"]}}'), 'O/R').conditional, []);
  assert.throws(() => parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a","t"],"conditional":["t"]}}'), /O\/R "conditional" needs a "summary"/);
  for (const conditional of ['["b"]', '["all"]', '[""]', '"t"']) {
    assert.throws(() => parseProfiles(entry(conditional)), /O\/R "conditional" needs a list of its "checks", the summary apart/, conditional);
  }
  assert.throws(() => parseProfiles(entry('["t","t"]')), /O\/R lists a conditional check twice/);
});

test('reads the code scans, none when not listed, and refuses a part that is missing or blank, a name among the checks, a repeat, or the local gate (T6553)', () => {
  const entry = (scans: string, gate = 'ci'): string => `{"O/R":{"main":"main","gate":"${gate}","checks":["a"],${LOCAL},"scans":${scans}}}`;
  const scan = '{"job":"scan","result":"Scan","app":"scanner"}';
  assert.deepEqual(profileFor(parseProfiles(entry(`[${scan}]`)), 'O/R').scans, [{ job: 'scan', result: 'Scan', app: 'scanner' }]);
  assert.deepEqual(profileFor(parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a"]}}'), 'O/R').scans, []);
  for (const scans of ['"scan"', '["scan"]', '[{"job":"scan","result":"Scan"}]', '[{"job":"scan","result":" ","app":"scanner"}]', '[{"job":"a","result":"Scan","app":"scanner"}]', '[{"job":"scan","result":"a","app":"scanner"}]']) {
    assert.throws(() => parseProfiles(entry(scans)), /O\/R "scans" needs a list of \{ "job", "result", "app" \} names/, scans);
  }
  assert.throws(() => parseProfiles(entry(`[${scan},${scan}]`)), /O\/R lists a scan job twice/);
  assert.throws(() => parseProfiles(entry(`[${scan}]`, 'local')), /O\/R "scans" needs the "ci" gate/);
});

test('the shipped repos.json names the job codeql.yml runs as teamrig\'s scan, and the check GitHub reports its findings in (T6553)', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/codeql.yml', import.meta.url), 'utf8');
  const jobs = [...workflow.matchAll(/^ {4}name: (.+)$/gm)].map(match => match[1]?.trim());
  assert.deepEqual(profileFor(readProfiles(), 'teamrig/teamrig').scans, jobs.map(job => ({ job, result: 'CodeQL', app: 'github-advanced-security' })));
});

test('the shipped repos.json leaves teamrig\'s windows and macOS test legs conditional, which a docs-only run does not make (T4617)', () => {
  const profiles = readProfiles();
  assert.deepEqual(profileFor(profiles, 'teamrig/teamrig').conditional, [
    'test (windows-latest, node 22, 1/2)',
    'test (windows-latest, node 22, 2/2)',
    'test (windows-latest, node 22, checks)',
    'test (windows-latest, node 22, kit)',
    'test (macos-latest, node 22)',
  ]);
});

test('the shipped repos.json requires every teamrig-pane Node 24 test leg, now its main runs Node 24 only (T5288)', () => {
  // T4033 moved the pane to Node 24 only, so a run lacking a Node 24 leg is not green, even with its summary passed.
  const pane = profileFor(readProfiles(), 'teamrig/ui');
  assert.deepEqual(pane.conditional, []);
  assert.deepEqual(pane.checks.filter(name => name.includes('node 22')), []);
  const job = (name: string): Job => ({ name, status: 'completed', conclusion: 'success', runId: 1, runAttempt: 1, started: true });
  const gates = pane.checks.filter(name => !name.startsWith('test ('));
  const legs = (node: string): string[] => ['ubuntu', 'windows', 'macos'].map(os => `test (${os}-latest, node ${node})`);
  const verdict = (names: string[]): string => verdictOf(plannedOut(evaluate(pane.checks, names.map(job), [], pane.summary), pane.summary, pane.conditional));
  assert.equal(verdict([...gates, ...legs('24')]), 'passed');
  assert.notEqual(verdict([...gates, ...legs('22')]), 'passed', 'a Node 22 run lacks the required Node 24 legs');
  assert.notEqual(verdict([...gates, ...legs('24').slice(0, 2)]), 'passed', 'the macOS leg is missing');
});

test('finds a repo under each of its aliases, any case, as the same profile, and lists it once by its own name (T3275)', () => {
  const profiles = parseProfiles(`{"Old/Repo":{"aliases":["New/Repo"],"main":"main","gate":"ci","checks":["a"]},"Other/Repo":{"main":"main","gate":"ci","checks":["b"]}}`);
  assert.equal(profileFor(profiles, 'new/repo'), profileFor(profiles, 'Old/Repo'));
  assert.equal(profileFor(profiles, 'New/Repo').slug, 'Old/Repo');
  assert.deepEqual(profileFor(profiles, 'Old/Repo').aliases, ['New/Repo']);
  assert.deepEqual(repoSlugs(profiles), ['Old/Repo', 'Other/Repo']);
});

test('refuses an alias that is no <owner>/<repo> name, or a name that would find two repos', () => {
  assert.throws(() => parseProfiles('{"O/R":{"aliases":"N/R","main":"main","gate":"ci","checks":["a"]}}'), /O\/R "aliases" needs a list of <owner>\/<repo> names/);
  assert.throws(() => parseProfiles('{"O/R":{"aliases":["N"],"main":"main","gate":"ci","checks":["a"]}}'), /O\/R "aliases" needs a list/);
  assert.throws(() => parseProfiles('{"O/R":{"aliases":["N/R/x"],"main":"main","gate":"ci","checks":["a"]}}'), /O\/R "aliases" needs a list/);
  assert.throws(
    () => parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a"]},"P/R":{"aliases":["o/r"],"main":"main","gate":"ci","checks":["a"]}}'),
    /repos\.json: o\/r names both O\/R and P\/R: a name finds one repo/,
  );
});

test('the shipped repos.json finds each repo under the name it had before the move as well', () => {
  const profiles = readProfiles();
  assert.equal(profileFor(profiles, 'teamrig/teamrig'), profileFor(profiles, 'GeneralA6/teamrig'));
  assert.equal(profileFor(profiles, 'teamrig/ui'), profileFor(profiles, 'GeneralA6/teamrig-pane'));
  assert.equal(profileFor(profiles, 'teamrig/ui'), profileFor(profiles, 'teamrig/teamrig-pane'));
  assert.equal(profileFor(profiles, 'teamrig/relay'), profileFor(profiles, 'teamrig/teamrig-relay'));
  assert.deepEqual(repoSlugs(profiles), ['teamrig/teamrig', 'teamrig/ui', 'teamrig/relay']);
});

test('the shipped repos.json lets ship open and merge relay pull requests on its CI jobs (T5879, renamed T7224)', () => {
  // The relay's .github/workflows/ci.yml jobs; its main ruleset requires only the summary, which needs the others.
  // Its rulesets match teamrig's (a merge queue rule beside main review's last-push approval), so it merges directly
  // as teamrig does, off the queue (T5745), and has no local runner: CI is its only proof.
  const relay = profileFor(readProfiles(), 'teamrig/relay');
  assert.equal(relay.main, 'main');
  assert.equal(relay.gate, 'ci');
  assert.deepEqual(relay.checks, ['scrub and DCO gates', 'dependency review', 'commit size rule', 'commit subject gate', 'every check passed']);
  assert.equal(relay.summary, 'every check passed');
  assert.equal(relay.queue, false);
  assert.deepEqual(relay.pullSections, ['Reach', 'Risks']);
  assert.deepEqual(relay.local, { runner: null });
  assert.equal(relay.release, null);
  assert.deepEqual(relay.aliases, ['teamrig/teamrig-relay']);
});

test('reads checkMinutes, 30 when not listed, and refuses one that is no positive whole number (#1341)', () => {
  const entry = (minutes: string): string => `{"O/R":{"main":"main","gate":"ci","checks":["a"],"checkMinutes":${minutes}}}`;
  assert.equal(profileFor(parseProfiles('{"O/R":{"main":"main","gate":"ci","checks":["a"]}}'), 'O/R').checkMinutes, 30);
  assert.equal(profileFor(parseProfiles(entry('45')), 'O/R').checkMinutes, 45);
  for (const minutes of ['0', '-1', '1.5', '"30"', 'null']) {
    assert.throws(() => parseProfiles(entry(minutes)), /O\/R "checkMinutes" needs a positive whole number of minutes/, minutes);
  }
});

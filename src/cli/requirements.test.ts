import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { isRecord } from '../core/guards.ts';
import type { RequirementProblem, RequirementsCheck } from '../requirements/requirements.ts';
import type { HostSource } from '../composition/host-ports.ts';
import { bareHost } from '../testing/bare-host.ts';
import { FakePathProbe } from '../testing/fake-processes.ts';
import { quietWorld } from '../testing/quiet-world.ts';
import { APP, CLAUDE_SESSION, CliHarness, findingLines, noticeOf, notesOf, TEAM, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const GIT_MISSING = 'git is not installed or not on PATH, and teamrig needs it: install it from git-scm.com, then restart Claude Code.';
const OLD_GIT = 'git 2.20.0 is older than teamrig needs (2.36.0 or later): install a newer git from git-scm.com, then restart Claude Code.';
const OLD_CLAUDE = 'Claude Code 2.1.130 is older than teamrig needs (2.1.139 or later): run claude update, then restart Claude Code.';
const OLD_HOST: RequirementProblem = { kind: 'host-old', host: 'Claude Code', running: '2.1.130', minimum: '2.1.139', update: 'claude update' };
const INSECURE_NODE: RequirementProblem = { kind: 'node-insecure', running: '24.6.0', fixed: '24.6.1', released: '2030-01-02' };
const NODE_ADVICE =
  'Node.js 24.6.0 misses the security fixes of 24.6.1 (2030-01-02): let running turns and queued steps end, install Node.js 24.6.1 or a later release of its line from nodejs.org, then restart Claude Code.';
const OTHER_SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';

function lacking(...problems: RequirementProblem[]): RequirementsCheck {
  return { problems: async () => problems };
}

function start(session: string = CLAUDE_SESSION, model?: string): string {
  return JSON.stringify({ session_id: session, cwd: APP, source: 'startup', ...(model === undefined ? {} : { model }) });
}


describe('the SessionStart hook tells the user what teamrig lacks', () => {
  it('shows each problem once per Claude Code session, and again for a new session', async () => {
    const kit = new CliHarness(TEAM);
    const requirements = lacking({ kind: 'git-old', running: '2.20.0' }, OLD_HOST);
    const run = (stdin: string): Promise<CliResult> => kit.run(['hook', 'session-start'], { stdin, env: { TEAMRIG_SESSION: 'lead' }, requirements });
    assert.equal(notesOf(await run(start())), `${OLD_GIT}\n${OLD_CLAUDE}`);
    assert.equal(notesOf(await run(start())), undefined);
    assert.equal(notesOf(await run(start(OTHER_SESSION))), `${OLD_GIT}\n${OLD_CLAUDE}`);
  });

  it("moves an ended session's notice record older than a week to the archive when it records a new one (T336)", async () => {
    const kit = new CliHarness(TEAM);
    const hints = join(TEAM_HOME, 'state', 'bind-hints.jsonl');
    const old = `${JSON.stringify({ v: 1, claudeSession: OTHER_SESSION, reason: 'git-old', at: '2029-12-20T10:00:00.000Z' })}\n`;
    await kit.files.write(hints, old);
    const result = await kit.run(['hook', 'session-start'], { stdin: start(), env: { TEAMRIG_SESSION: 'lead' }, requirements: lacking({ kind: 'git-old', running: '2.20.0' }) });
    assert.equal(notesOf(result), OLD_GIT);
    assert.equal(await kit.files.read(join(TEAM_HOME, 'state', 'archive', 'bind-hints-20300108.jsonl')), old);
    assert.equal((await kit.files.read(hints))?.includes(OTHER_SESSION), false);
  });

  it('shows it every time when the payload names no session', async () => {
    const kit = new CliHarness(TEAM);
    const run = (): Promise<CliResult> => kit.run(['hook', 'session-start'], { stdin: JSON.stringify({ cwd: APP }), env: { TEAMRIG_SESSION: 'lead' }, requirements: lacking({ kind: 'git-old', running: '2.20.0' }) });
    assert.equal(notesOf(await run()), OLD_GIT);
    assert.equal(notesOf(await run()), OLD_GIT);
  });

  it('shows it under the model notice', async () => {
    const result = await new CliHarness(TEAM).run(['hook', 'session-start'], { stdin: start(CLAUDE_SESSION, 'claude-sonnet-5'), env: { TEAMRIG_SESSION: 'lead' }, requirements: lacking({ kind: 'git-old', running: '2.20.0' }) });
    const notice = notesOf(result) ?? '';
    assert.ok(notice.startsWith('MODEL app-lead runs model claude-sonnet-5'), notice);
    assert.ok(notice.endsWith(`\n${OLD_GIT}`), notice);
  });

  it('leaves out of an opening start what its status line names, and keeps it where no status line shows (T6213)', async () => {
    const kit = new CliHarness(TEAM);
    const requirements = lacking({ kind: 'git-missing' }, OLD_HOST);
    const opened = await kit.run(['hook', 'session-start'], { stdin: start(), env: { TEAMRIG_SESSION: 'lead' }, requirements });
    assert.match(noticeOf(opened) ?? '', /no git on PATH/);
    assert.equal(notesOf(opened), OLD_CLAUDE);
    const compacted = await kit.run(['hook', 'session-start'], { stdin: JSON.stringify({ cwd: APP, source: 'compact' }), env: { TEAMRIG_SESSION: 'lead' }, requirements });
    assert.equal(notesOf(compacted), `${GIT_MISSING}\n${OLD_CLAUDE}`);
  });

  it("warns of a Node.js that misses security fixes at the lead's start only, as one machine runs one Node.js (T7510)", async () => {
    const kit = new CliHarness(TEAM);
    const run = (session: string, host: string): Promise<CliResult> => kit.run(['hook', 'session-start'], { stdin: start(host), env: { TEAMRIG_SESSION: session }, requirements: lacking(INSECURE_NODE, OLD_HOST) });
    assert.equal(notesOf(await run('lead', CLAUDE_SESSION)), `${NODE_ADVICE}\n${OLD_CLAUDE}`);
    assert.equal(notesOf(await run('alpha', OTHER_SESSION)), OLD_CLAUDE);
  });

  it('says nothing when nothing is missing', async () => {
    const result = await new CliHarness(TEAM).run(['hook', 'session-start'], { stdin: start(), env: { TEAMRIG_SESSION: 'lead' } });
    assert.equal(notesOf(result), undefined);
  });

  it('shows only the status line outside a team, with its gaps, and gives the model no context (T6213)', async () => {
    const result = await new CliHarness(TEAM, null).run(['hook', 'session-start'], { stdin: start(), requirements: lacking({ kind: 'git-missing' }) });
    assert.equal(result.code, EXIT.ok);
    assert.equal(result.stdout.length, 1);
    const printed: unknown = JSON.parse(result.stdout[0] ?? '');
    assert.ok(isRecord(printed));
    assert.deepEqual(Object.keys(printed), ['systemMessage']);
    assert.match(noticeOf(result) ?? '', / active · .* · no team yet: .*no git on PATH/);
    assert.equal(notesOf(result), undefined);
  });
});

describe('team create and doctor tell the user what teamrig lacks', () => {
  const shop = resolve('/', 'w', 'shop');
  const create = ['team', 'create', 'shop', '--sessions', 'api,web', '--project', shop];

  it('team create warns first, then sets the team up', async () => {
    const result = await new CliHarness(null, null).run(create, { probe: new FakePathProbe({ folders: [shop] }), requirements: lacking(OLD_HOST) });
    assert.equal(result.code, EXIT.ok);
    assert.equal(result.stdout[0], `WARN ${OLD_CLAUDE}`);
    assert.ok(result.stdout.some((line) => line.startsWith('CREATED ')));
  });

  it('team create warns of a Node.js that misses security fixes, and sets the team up (T7510)', async () => {
    const result = await new CliHarness(null, null).run(create, { probe: new FakePathProbe({ folders: [shop] }), requirements: lacking(INSECURE_NODE) });
    assert.equal(result.code, EXIT.ok);
    assert.equal(result.stdout[0], `WARN ${NODE_ADVICE}`);
  });

  it('team create, under an AI CLI no adapter names, tells the person to open a new terminal rather than restart one (T5587)', async () => {
    const unnamed: HostSource = (seen) => ({ ...quietWorld().host(seen), launcher: bareHost().launcher });
    const result = await new CliHarness(null, null).run(create, { host: unnamed, requirements: lacking({ kind: 'git-missing' }) });
    assert.equal(result.stdout[0], 'WARN git is not installed or not on PATH, and teamrig needs it: install it from git-scm.com, then open a new terminal.');
  });

  it('team create warns even when it then refuses', async () => {
    const result = await new CliHarness(null, null).run(create, { requirements: lacking({ kind: 'git-missing' }) });
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual(result.stdout, [`WARN ${GIT_MISSING}`, `REFUSED the project folder ${shop} does not exist`]);
  });

  it('doctor counts each as a finding', async () => {
    const kit = new CliHarness(TEAM);
    await kit.holdSetUpMachine();
    const result = await kit.run(['doctor'], { requirements: lacking({ kind: 'git-missing' }) });
    assert.deepEqual(findingLines(result.stdout), ['DOCTOR 1 finding(s), team app', `WARN requirement ${GIT_MISSING}`]);
  });
});

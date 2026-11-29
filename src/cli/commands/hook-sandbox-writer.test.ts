import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import type { SessionRestriction } from '../../ports/host/index.ts';
import type { PathProbe } from '../../core/path-probe.ts';
import { APP, CLAUDE_SESSION, CliHarness, CONFIG_PATH, KIT, POINTER, TEAM, TEAM_HOME, type CliResult } from '../../testing/cli-harness.ts';
import { FakePathProbe } from '../../testing/fake-processes.ts';
import { hostReadingRestriction, SHIPPED_HOST } from '../../testing/host.ts';
import { resultLine } from './hook-sandbox-writer.ts';

const TRANSCRIPT = join(APP, 'rollout.jsonl');
const SANDBOXED: SessionRestriction = { approval: 'never', sandbox: 'workspace-write', network: false, profile: undefined };
/** A host whose launcher reads every transcript as a sandboxed session's. */
const SANDBOXED_HOST = hostReadingRestriction(() => SANDBOXED);
const UNSANDBOXED_HOST = hostReadingRestriction(() => ({ ...SANDBOXED, sandbox: 'none' }));
/** A tab bound to lead whose run is an agent's, as the shipped host marks one. */
const LEAD_AGENT = { TEAMRIG_SESSION: 'lead', CLAUDECODE: '1' };
const SET = ['hook', 'guards', 'push-guard', 'exec-guard', 'route-allow', 'sandbox-writer'];
const CALL = 'toolu_01';

function payload(command: string, id: string | undefined): string {
  return JSON.stringify({
    hook_event_name: 'PreToolUse',
    session_id: CLAUDE_SESSION,
    transcript_path: TRANSCRIPT,
    cwd: APP,
    tool_name: 'Bash',
    tool_input: { command, description: 'the model\'s words' },
    ...(id === undefined ? {} : { tool_use_id: id }),
  });
}

interface WriterOptions {
  readonly id?: string | undefined;
  readonly host?: typeof SHIPPED_HOST;
  readonly env?: Readonly<Record<string, string>>;
  readonly probe?: PathProbe;
}

async function writer(kit: CliHarness, command: string, options: WriterOptions = {}): Promise<CliResult> {
  await kit.files.write(TRANSCRIPT, '{}\n');
  return kit.run(SET, {
    stdin: payload(command, 'id' in options ? options.id : CALL),
    env: options.env ?? LEAD_AGENT,
    host: options.host ?? SANDBOXED_HOST,
    ...(options.probe === undefined ? {} : { probe: options.probe }),
  });
}

function hookOutput(result: CliResult): JsonRecord | undefined {
  const [line] = result.stdout;
  const parsed: unknown = line === undefined ? undefined : JSON.parse(line);
  const output = isRecord(parsed) ? parsed['hookSpecificOutput'] : undefined;
  return isRecord(output) ? output : undefined;
}

function decisionOf(result: CliResult): string | undefined {
  const decision = hookOutput(result)?.['permissionDecision'];
  return typeof decision === 'string' ? decision : undefined;
}

function rewrittenOf(result: CliResult): JsonRecord | undefined {
  const input = hookOutput(result)?.['updatedInput'];
  return isRecord(input) ? input : undefined;
}

function reasonOf(result: CliResult): string {
  const reason = hookOutput(result)?.['permissionDecisionReason'];
  return typeof reason === 'string' ? reason : '';
}


describe('the sandbox writer (T6012 W1)', () => {
  it("runs a sandboxed model's teamrig line as its session and rewrites the call to read the stored result", async () => {
    const kit = new CliHarness(TEAM);
    const result = await writer(kit, 'teamrig add --title "Write the plan" --description "Why" --priority p1 --session lead');
    assert.equal(decisionOf(result), 'allow');
    assert.deepEqual(rewrittenOf(result), { command: `teamrig result ${CALL} --session lead`, description: "the model's words" });
    const stored: unknown = JSON.parse((await kit.files.read(join(TEAM_HOME, 'state', 'results', 'lead', `${CALL}.json`))) ?? '{}');
    assert.ok(isRecord(stored) && stored['code'] === 0, 'the run ended well and its result is kept under the call id');
    const list = await kit.run(['list', '--session', 'lead'], { env: LEAD_AGENT });
    assert.match(list.stdout.join('\n'), /Write the plan/, 'the task is in the register');
  });

  it("keeps the agent's mark on the act it runs (C4)", async () => {
    const kit = new CliHarness(TEAM);
    await writer(kit, 'teamrig add --title "Marked" --description "Why" --priority p1 --session lead');
    const acts = (await kit.files.read(join(TEAM_HOME, 'state', 'acts.jsonl'))) ?? '';
    const act = acts.split('\n').find((line) => line.includes('"command":"add"'));
    assert.match(act ?? '', /"by":\{"kind":"agent","mark":"CLAUDECODE"\}/);
  });

  it('runs a call id once: the same call asked again reads the kept result back', async () => {
    const kit = new CliHarness(TEAM);
    await writer(kit, 'teamrig add --title "Once" --description "Why" --priority p1 --session lead');
    const again = await writer(kit, 'teamrig add --title "Once" --description "Why" --priority p1 --session lead');
    assert.equal(rewrittenOf(again)?.['command'], `teamrig result ${CALL} --session lead`);
    const list = await kit.run(['list', '--session', 'lead'], { env: LEAD_AGENT });
    assert.equal(list.stdout.join('\n').match(/Once/g)?.length, 1, 'one task, not two');
  });

  it('refuses a teamrig line it will not take, and runs nothing', async () => {
    const kit = new CliHarness(TEAM);
    for (const line of ['teamrig add --title x --session lead && ls', 'teamrig add --title x --session alpha', 'TEAMRIG_SESSION=alpha teamrig who']) {
      const result = await writer(kit, line);
      assert.equal(decisionOf(result), 'deny', line);
      assert.match(reasonOf(result), /sandbox writer/, line);
    }
    assert.equal(await kit.files.read(join(TEAM_HOME, 'state', 'results', 'lead', `${CALL}.json`)), undefined);
  });

  it('refuses a call the host gave no id, as its result could not be read back', async () => {
    const kit = new CliHarness(TEAM);
    const result = await writer(kit, 'teamrig who', { id: undefined });
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /no id/);
  });

  it('refuses inbox read from a tab no inbox read bound, which would bind it (C3)', async () => {
    const kit = new CliHarness(TEAM);
    const result = await writer(kit, 'teamrig inbox read --session lead');
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /would bind this tab/);
  });

  it('leaves a line that runs no teamrig, an unsandboxed session, and a host that reads no restriction alone', async () => {
    const kit = new CliHarness(TEAM);
    assert.equal(rewrittenOf(await writer(kit, 'ls')), undefined);
    assert.equal(rewrittenOf(await writer(kit, 'teamrig who', { host: UNSANDBOXED_HOST })), undefined);
    assert.equal(rewrittenOf(await writer(kit, 'teamrig who', { host: SHIPPED_HOST })), undefined);
    assert.equal(await kit.files.read(join(TEAM_HOME, 'state', 'results', 'lead', `${CALL}.json`)), undefined);
  });
});

describe('the sandbox writer: team create (T6012 W2)', () => {
  const WEB_CONFIG = join(KIT, 'teams', 'web', 'config.json');
  const options = { probe: new FakePathProbe({ folders: [APP] }) } as const;

  it('creates a sub-team under the team its lead leads, outside the sandbox, as the lead', async () => {
    const kit = new CliHarness(TEAM);
    const result = await writer(kit, 'teamrig team create web --sessions lead,ui --parent app', options);
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
    const stored: unknown = JSON.parse((await kit.files.read(join(TEAM_HOME, 'state', 'results', 'lead', `${CALL}.json`))) ?? '{}');
    assert.ok(isRecord(stored) && stored['code'] === 0, JSON.stringify(stored));
    const config: unknown = JSON.parse((await kit.files.read(WEB_CONFIG)) ?? '{}');
    assert.ok(isRecord(config) && isRecord(config['team']), 'the new team has a config');
    assert.deepEqual(config['team'], { id: 'web', parent: 'app' });
  });

  it("refuses team create from a worker, and under a team its caller does not lead, writing no team", async () => {
    const kit = new CliHarness(TEAM);
    const worker = await writer(kit, 'teamrig team create web --sessions lead,ui --parent app', { ...options, env: { TEAMRIG_SESSION: 'alpha', CLAUDECODE: '1' } });
    assert.equal(decisionOf(worker), 'deny');
    assert.match(reasonOf(worker), /for a team's lead only/);
    const elsewhere = await writer(kit, 'teamrig team create web --sessions lead,ui --parent other', options);
    assert.equal(decisionOf(elsewhere), 'deny');
    assert.match(reasonOf(elsewhere), /--parent other is not the team this session leads/);
    assert.equal(await kit.files.read(WEB_CONFIG), undefined);
  });
});

describe('the sandbox writer: hire and retire (T6012 W2, D2, D3)', () => {
  /** A team whose lead hires by itself, with alpha holding a role. */
  const HIRING_TEAM: JsonRecord = { ...TEAM, roles: { lead: 'lead', securityReviewer: 'alpha' }, hiring: { policy: 'lead' } };

  /** What the writer's run of the call printed and how it ended, from the kept result. */
  async function keptRun(kit: CliHarness): Promise<{ readonly code: unknown; readonly printed: string }> {
    const stored: unknown = JSON.parse((await kit.files.read(join(TEAM_HOME, 'state', 'results', 'lead', `${CALL}.json`))) ?? '{}');
    assert.ok(isRecord(stored), 'a result is kept');
    const lines = [stored['stdout'], stored['stderr']].flatMap((each) => (Array.isArray(each) ? each.filter((line) => typeof line === 'string') : []));
    return { code: stored['code'], printed: lines.join('\n') };
  }

  async function sessionsOf(kit: CliHarness): Promise<unknown> {
    const config: unknown = JSON.parse((await kit.files.read(CONFIG_PATH)) ?? '{}');
    return isRecord(config) ? config['sessions'] : undefined;
  }

  it('hires a session for the lead on its own host', async () => {
    const kit = new CliHarness(HIRING_TEAM);
    const result = await writer(kit, 'teamrig hire ui --scope "the UI" --reason "More work" --yes');
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
    const run = await keptRun(kit);
    assert.equal(run.code, 0, run.printed);
    assert.deepEqual(await sessionsOf(kit), ['lead', 'alpha', 'bravo', 'ui']);
  });

  it("refuses a hire on a model the caller's host does not run, adding no session", async () => {
    const kit = new CliHarness(HIRING_TEAM);
    await writer(kit, 'teamrig hire ui --scope "the UI" --reason "More work" --model gpt-5 --yes');
    const run = await keptRun(kit);
    assert.notEqual(run.code, 0);
    assert.match(run.printed, /--model gpt-5/);
    assert.deepEqual(await sessionsOf(kit), ['lead', 'alpha', 'bravo']);
  });

  it('refuses the retire of a role holder, keeping it on the team (D3)', async () => {
    const kit = new CliHarness(HIRING_TEAM);
    await writer(kit, 'teamrig retire alpha --to bravo --reason "Done" --yes');
    const run = await keptRun(kit);
    assert.notEqual(run.code, 0);
    assert.match(run.printed, /alpha holds roles\.securityReviewer/);
    assert.deepEqual(await sessionsOf(kit), ['lead', 'alpha', 'bravo']);
  });
});

describe('the sandbox writer: bootstrap (T6012 W2, D4)', () => {
  const WEB = join(KIT, 'teams', 'web');
  const options = { probe: new FakePathProbe({ folders: [APP] }), env: { CLAUDECODE: '1' } } as const;
  const CREATE = 'teamrig team create web --sessions lead,ui';

  /** A folder tied to no team: no team config, no pointer. */
  const unbound = (): CliHarness => new CliHarness(null, null);

  it('creates a new team from a tab bound to none, binds the tab as its lead and rewrites the call to read the result', async () => {
    const kit = unbound();
    const result = await writer(kit, CREATE, options);
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
    assert.deepEqual(rewrittenOf(result), { command: `teamrig result ${CALL} --session lead`, description: "the model's words" });
    const config: unknown = JSON.parse((await kit.files.read(join(WEB, 'config.json'))) ?? '{}');
    assert.ok(isRecord(config) && isRecord(config['team']), 'the new team has a config');
    const stored: unknown = JSON.parse((await kit.files.read(join(WEB, 'state', 'results', 'lead', `${CALL}.json`))) ?? '{}');
    assert.ok(isRecord(stored) && stored['code'] === 0, JSON.stringify(stored));
    assert.match((await kit.files.read(POINTER)) ?? '', /"web"/, 'the folder points at the new team');
  });

  it('reads a repeat of the same call back from its kept result, running team create once', async () => {
    const kit = unbound();
    await writer(kit, CREATE, options);
    const resultFile = join(WEB, 'state', 'results', 'lead', `${CALL}.json`);
    const first = await kit.files.read(resultFile);
    await kit.files.remove(POINTER);
    const again = await writer(kit, CREATE, options);
    assert.equal(decisionOf(again), 'allow', reasonOf(again));
    assert.equal(rewrittenOf(again)?.['command'], `teamrig result ${CALL} --session lead`);
    assert.equal(await kit.files.read(resultFile), first, 'the kept result is the first run, not a second');
  });

  it('refuses team create of a team that already exists, binding nothing', async () => {
    const kit = unbound();
    await kit.run(['team', 'create', 'web', '--sessions', 'lead,ui'], { probe: options.probe });
    await kit.files.remove(POINTER);
    const result = await writer(kit, CREATE, { ...options, id: 'toolu_02' });
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /already exists/);
    assert.equal(await kit.files.read(join(WEB, 'state', 'results', 'lead', 'toolu_02.json')), undefined);
  });

  it('refuses any other teamrig line from a tab bound to no team', async () => {
    const result = await writer(unbound(), 'teamrig who', options);
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /bound to no team/);
  });

  it('refuses a dry run with what it printed, making and binding no team', async () => {
    const kit = unbound();
    const result = await writer(kit, `${CREATE} --dry-run`, options);
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /bound this tab to no team\. It printed:\n./);
    assert.equal(await kit.files.read(join(WEB, 'config.json')), undefined);
  });

  it('leaves a line that runs no teamrig alone', async () => {
    assert.equal(hookOutput(await writer(unbound(), 'ls', options)), undefined);
  });
});

describe('resultLine', () => {
  it('reads the result by the program the model ran, quoted for its shell', () => {
    assert.equal(resultLine('bash', 'teamrig', 'c1', 'lead'), 'teamrig result c1 --session lead');
    assert.equal(resultLine('bash', '/k/bin/teamrig', 'c1', 'lead'), "'/k/bin/teamrig' result c1 --session lead");
    assert.equal(resultLine('powershell', 'C:/k/bin/teamrig.cmd', 'c1', 'lead'), "& 'C:/k/bin/teamrig.cmd' result c1 --session lead");
  });
});

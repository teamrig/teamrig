import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import type { SessionRestriction } from '../../ports/host/index.ts';
import type { PathProbe } from '../../core/path-probe.ts';
import { APP, CLAUDE_SESSION, CliHarness, CONFIG_PATH, KIT, POINTER, TEAM, TEAM_HOME, type CliResult, type RunOptions } from '../../testing/cli-harness.ts';
import { FakePathProbe, FakeProcesses } from '../../testing/fake-processes.ts';
import { FakeHostMemory } from '../../testing/fake-host-memory.ts';
import { SessionLog } from '../../sessions/log.ts';
import type { SessionStart } from '../../ports/host/index.ts';
import { MemoryFiles } from '../../testing/memory-files.ts';
import { hostReadingRestriction, hostRestricting, hostTelling, SHIPPED_HOST, shippedHost } from '../../testing/host.ts';
import type { ShippedHosts } from '../../composition/host-ports.ts';
import { SUB_TEAMS, teamConfigOf, treeHarness } from '../../testing/team-tree.ts';
import { formatConfig } from '../../config/load.ts';
import { runCli } from '../run.ts';
import { resultLine } from './hook-sandbox-writer.ts';

const TRANSCRIPT = join(APP, 'rollout.jsonl');
const SANDBOXED: SessionRestriction = { approval: 'never', sandbox: 'workspace-write', network: false, profile: undefined };
/** The sandboxes, approvals and network a start can pass on the test hosts that pass any. */
const PASSED = {
  sandboxes: ['read-only', 'workspace-write', 'none'],
  approvals: ['untrusted', 'on-request', 'on-failure', 'never'],
  approvalOrder: [['untrusted'], ['on-request', 'on-failure'], ['never']],
  network: true,
} as const;
/** A host whose launcher reads every transcript as a sandboxed session's, and passes every restriction to a start. */
const SANDBOXED_HOST = hostReadingRestriction(() => SANDBOXED, PASSED);
/** A sandboxed host that passes no restriction to a start. */
const UNPASSING_HOST = hostReadingRestriction(() => SANDBOXED);
/** A sandboxed host that ranks the caller's approval but passes no sandbox, so the rank holds and the run refuses. */
const SANDBOXLESS_HOST = hostReadingRestriction(() => SANDBOXED, { sandboxes: [], approvals: ['never'], approvalOrder: [['never']] });
/** A sandboxed host that passes approvals but ranks none of them (T7504). */
const UNRANKING_HOST = hostReadingRestriction(() => SANDBOXED, { sandboxes: PASSED.sandboxes, approvals: PASSED.approvals, network: true });
const UNSANDBOXED_HOST = hostReadingRestriction(() => ({ ...SANDBOXED, sandbox: 'none' }));

/** A sandboxed host that says the session started in `projectDir`, whatever folder a call runs in. */
function sandboxedStartedIn(projectDir: string): typeof SHIPPED_HOST {
  const telling = hostTelling({ projectDir });
  return (given) => {
    const host = telling(given);
    return { ...host, launcher: { ...host.launcher, restrictionReading: () => SANDBOXED, restrictions: PASSED } };
  };
}
/** A tab bound to lead whose run is an agent's, as the shipped host marks one. */
const LEAD_AGENT = { TEAMRIG_SESSION: 'lead', CLAUDECODE: '1' };
const SET = ['hook', 'guards', 'push-guard', 'exec-guard', 'route-allow', 'sandbox-writer'];
const CALL = 'toolu_01';

function payload(command: string, id: string | undefined, cwd: string = APP): string {
  return JSON.stringify({
    hook_event_name: 'PreToolUse',
    session_id: CLAUDE_SESSION,
    transcript_path: TRANSCRIPT,
    cwd,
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
  /** The folder the host says the call runs in; default the project. */
  readonly cwd?: string;
  readonly userHome?: string;
  /** The files the run sees in place of the harness's own, such as one that races a write. */
  readonly files?: MemoryFiles;
  /** The processes the run starts, such as a closed session's reopen. */
  readonly processes?: FakeProcesses;
  /** The host memory a reopen weighs its room by. */
  readonly memory?: FakeHostMemory;
  /** Words the hook's own line carries past its set, such as the `--host` a Codex hook line names. */
  readonly hookArgs?: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly shippedHosts?: ShippedHosts;
}

/** What the harness gives the run of the hook line that asks about `command`. */
function runOptionsOf(command: string, options: WriterOptions): RunOptions {
  return {
    stdin: payload(command, 'id' in options ? options.id : CALL, options.cwd),
    env: options.env ?? LEAD_AGENT,
    host: options.host ?? SANDBOXED_HOST,
    ...(options.probe === undefined ? {} : { probe: options.probe }),
    ...(options.userHome === undefined ? {} : { userHome: options.userHome }),
    ...(options.files === undefined ? {} : { files: options.files }),
    ...(options.processes === undefined ? {} : { processes: options.processes }),
    ...(options.memory === undefined ? {} : { memory: options.memory }),
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.shippedHosts === undefined ? {} : { shippedHosts: options.shippedHosts }),
  };
}

async function writer(kit: CliHarness, command: string, options: WriterOptions = {}): Promise<CliResult> {
  await (options.files ?? kit.files).write(TRANSCRIPT, '{}\n');
  return kit.run([...SET, ...(options.hookArgs ?? [])], runOptionsOf(command, options));
}

/** The same hook line as a resident teamrig runs it: what it printed, and how often it handed the call back. */
async function servedWriter(kit: CliHarness, command: string, options: WriterOptions = {}): Promise<{ readonly handedBack: number; readonly result: CliResult }> {
  await (options.files ?? kit.files).write(TRANSCRIPT, '{}\n');
  const stdout: string[] = [];
  const stderr: string[] = [];
  let handedBack = 0;
  const runtime = kit.runtime(runOptionsOf(command, options), { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) });
  const code = await runCli([...SET, ...(options.hookArgs ?? [])], {
    ...runtime,
    handBack: () => {
      handedBack += 1;
    },
  });
  return { handedBack, result: { code, stdout, stderr } };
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

/** The `open` section of the config at `path`. */
async function openOf(kit: CliHarness, path: string): Promise<unknown> {
  const config: unknown = JSON.parse((await kit.files.read(path)) ?? '{}');
  return isRecord(config) ? config['open'] : undefined;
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

  it('hands a call a resident teamrig answers back before it runs the line, so the client alone runs it (T8057)', async () => {
    const kit = new CliHarness(TEAM);
    const add = 'teamrig add --title "Served" --description "Why" --priority p1 --session lead';
    const resultFile = join(TEAM_HOME, 'state', 'results', 'lead', `${CALL}.json`);
    const tasks = async (): Promise<number> => (await kit.run(['list', '--session', 'lead'], { env: LEAD_AGENT })).stdout.join('\n').match(/Served/g)?.length ?? 0;
    const served = await servedWriter(kit, add);
    assert.deepEqual([served.handedBack, rewrittenOf(served.result)], [1, undefined]);
    assert.deepEqual([await kit.files.read(resultFile), await tasks()], [undefined, 0], 'the served run did nothing');
    assert.equal(rewrittenOf(await writer(kit, add))?.['command'], `teamrig result ${CALL} --session lead`);
    assert.equal(await tasks(), 1);
    const again = await servedWriter(kit, add);
    assert.equal(again.handedBack, 0, 'a kept result is only read, so the resident teamrig answers it');
    assert.equal(rewrittenOf(again.result)?.['command'], `teamrig result ${CALL} --session lead`);
    assert.equal(await tasks(), 1);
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

  const SUB_TEAM = 'teamrig team create web --sessions lead,ui --parent app';

  it("gives the sub-team its caller's own sandbox, approval and network as its open.restriction (E2)", async () => {
    const kit = new CliHarness(TEAM);
    const result = await writer(kit, SUB_TEAM, options);
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
    assert.deepEqual(await openOf(kit, WEB_CONFIG), { restriction: { sandbox: 'workspace-write', approval: 'never', network: false } });
    const unsaid = new CliHarness(TEAM);
    const unsaidRun = await writer(unsaid, SUB_TEAM, { ...options, host: hostReadingRestriction(() => ({ ...SANDBOXED, network: undefined }), PASSED) });
    assert.equal(decisionOf(unsaidRun), 'allow', reasonOf(unsaidRun));
    assert.deepEqual(await openOf(unsaid, WEB_CONFIG), { restriction: { sandbox: 'workspace-write', approval: 'never', network: false } }, 'a network the host does not say of is pinned off');
    const strict = new CliHarness(TEAM);
    const strictRun = await writer(strict, SUB_TEAM, { ...options, host: hostReadingRestriction(() => ({ ...SANDBOXED, sandbox: 'read-only', approval: 'untrusted' }), PASSED) });
    assert.equal(decisionOf(strictRun), 'allow', reasonOf(strictRun));
    assert.deepEqual(await openOf(strict, WEB_CONFIG), { restriction: { sandbox: 'read-only', approval: 'untrusted' } }, 'read-only reads no network, so none is pinned');
  });

  it('refuses a caller whose approval the order cannot rank, writing no team', async () => {
    const kit = new CliHarness(TEAM);
    const result = await writer(kit, SUB_TEAM, { ...options, host: hostReadingRestriction(() => ({ ...SANDBOXED, approval: 'granular' }), PASSED) });
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /gives the new team its caller's restriction, but the caller's approval granular is not one teamrig can rank/);
    assert.equal(await kit.files.read(WEB_CONFIG), undefined);
  });

  it('refuses a line that sets the sandbox, approval or network itself, writing no team (E6)', async () => {
    const kit = new CliHarness(TEAM);
    for (const flag of ['--sandbox none', '--approval never', '--network on']) {
      const result = await writer(kit, `${SUB_TEAM} ${flag}`, options);
      assert.equal(decisionOf(result), 'deny', flag);
      assert.match(reasonOf(result), /sandbox writer/, flag);
    }
    assert.equal(await kit.files.read(WEB_CONFIG), undefined);
  });

  it("keeps the run's refusal on a host that cannot pass the caller's restriction, writing no team", async () => {
    const kit = new CliHarness(TEAM);
    await writer(kit, SUB_TEAM, { ...options, host: SANDBOXLESS_HOST });
    const stored: unknown = JSON.parse((await kit.files.read(join(TEAM_HOME, 'state', 'results', 'lead', `${CALL}.json`))) ?? '{}');
    assert.ok(isRecord(stored) && stored['code'] !== 0, JSON.stringify(stored));
    assert.match(JSON.stringify([stored['stdout'], stored['stderr']]), /cannot start a session under/);
    assert.equal(await kit.files.read(WEB_CONFIG), undefined);
  });

  it("checks the new team's restriction on the hook line's host, not the team's first host (T6225)", async () => {
    const kit = new CliHarness({ ...TEAM, hosts: ['claude-code', 'antigravity-cli'] });
    const shippedHosts = { 'claude-code': shippedHost(UNPASSING_HOST), 'antigravity-cli': shippedHost(SANDBOXED_HOST) };
    const result = await writer(kit, SUB_TEAM, { ...options, hookArgs: ['--host', 'antigravity-cli'], shippedHosts });
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
    const stored: unknown = JSON.parse((await kit.files.read(join(TEAM_HOME, 'state', 'results', 'lead', `${CALL}.json`))) ?? '{}');
    assert.ok(isRecord(stored) && stored['code'] === 0, JSON.stringify(stored));
    assert.deepEqual(await openOf(kit, WEB_CONFIG), { restriction: { sandbox: 'workspace-write', approval: 'never', network: false } });
  });
});

describe('the sandbox writer: hire and retire (T6012 W2, D2, D3)', () => {
  /** A restriction no looser than SANDBOXED's: read-only reaches no network, so the caller's network off holds. */
  const STRICT = { sandbox: 'read-only', approval: 'never' } as const;
  /** A team whose lead hires by itself, with alpha holding a role, whose sessions start no looser than the lead. */
  const HIRING_TEAM: JsonRecord = { ...TEAM, roles: { lead: 'lead', securityReviewer: 'alpha' }, hiring: { policy: 'lead' }, open: { restriction: STRICT } };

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

  it('reopens a session it hired, closed since, on a wake through the writer, under the restriction its team pins (E5)', async () => {
    const kit = new CliHarness(HIRING_TEAM);
    assert.equal(decisionOf(await writer(kit, 'teamrig hire ui --scope "the UI" --reason "More work" --yes')), 'allow');
    await new SessionLog(kit.files, join(TEAM_HOME, 'state', 'session-log.jsonl')).append({
      kind: 'close', session: 'ui', by: 'idle-pass', at: '2030-01-08T08:00:00.000Z', hostSession: CLAUDE_SESSION, idleMinutes: 63, freedMb: 1600, folder: APP,
    });
    const processes = new FakeProcesses();
    const memory = new FakeHostMemory().lists([], { usedMb: 40_000, limitMb: 100_700 });
    const wake = await writer(kit, 'teamrig inbox add --session lead --to ui --text "Go on" --wake now', { id: 'toolu_02', probe: new FakePathProbe({ folders: [APP] }), processes, memory });
    assert.equal(decisionOf(wake), 'allow', reasonOf(wake));
    const reopen = processes.hidden.find((start) => start.args[1] === 'idle-open');
    assert.deepEqual(reopen?.args.slice(2), ['ui', '--team', 'app', '--project', APP], 'the wake started its reopen, which runs no restriction of its own');
    // Every start, the reopen's too, runs launch, which reads the restriction from the team config at that moment.
    const spelled = (start: SessionStart): readonly string[] => [...(start.sandbox === undefined ? [] : ['--sandbox', start.sandbox]), ...(start.approval === undefined ? [] : ['--approval', start.approval])];
    const started = new FakeProcesses();
    const claude = '/usr/local/bin/claude';
    const launch = await kit.run(['launch', 'ui', '--team', 'app', '--project', APP, '--no-prompt'], {
      probe: new FakePathProbe({ folders: [APP], files: [claude] }), processes: started, env: { PATH: '/usr/local/bin' }, host: hostRestricting(PASSED, spelled),
    });
    assert.equal(launch.code, 0, [...launch.stdout, ...launch.stderr].join('\n'));
    assert.deepEqual(started.ran.map((run) => run.args), [['--sandbox', 'read-only', '--approval', 'never']]);
  });

  it('refuses a hire whose new session would start looser than the caller, or under what the AI CLI leaves unpinned, adding no session (E1)', async () => {
    const cases = [
      { restriction: {}, reason: /hire ui would add a session that starts looser than this one: its sandbox is left to the AI CLI's own config/ },
      { restriction: { sandbox: 'read-only' }, reason: /its approval is left to the AI CLI's own config/ },
      { restriction: { sandbox: 'none', approval: 'never' }, reason: /its sandbox none is looser than the caller's workspace-write/ },
    ];
    for (const { restriction, reason } of cases) {
      const kit = new CliHarness({ ...HIRING_TEAM, open: { restriction } });
      const result = await writer(kit, 'teamrig hire ui --scope "the UI" --reason "More work" --yes');
      assert.equal(decisionOf(result), 'deny', JSON.stringify(restriction));
      assert.match(reasonOf(result), reason, JSON.stringify(restriction));
      assert.deepEqual(await sessionsOf(kit), ['lead', 'alpha', 'bravo'], JSON.stringify(restriction));
    }
  });

  it('refuses a hire line that names no session id, or more than one', async () => {
    const kit = new CliHarness(HIRING_TEAM);
    for (const line of ['teamrig hire --scope "the UI" --reason "More work"', 'teamrig hire ui web --scope "the UI" --reason "More work"']) {
      const result = await writer(kit, line);
      assert.equal(decisionOf(result), 'deny', line);
      assert.match(reasonOf(result), /hire takes one session id/, line);
    }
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

describe('the sandbox writer: open (T6012 W2, E3)', () => {
  /** A restriction no looser than SANDBOXED's: read-only reaches no network, so the caller's network off holds. */
  const STRICT = { restriction: { sandbox: 'read-only', approval: 'never' } } as const;

  async function kept(kit: CliHarness): Promise<boolean> {
    return (await kit.files.read(join(TEAM_HOME, 'state', 'results', 'lead', `${CALL}.json`))) !== undefined;
  }

  it("opens a session of the lead's own team that starts no looser than the lead, outside the sandbox", async () => {
    const kit = await treeHarness({ open: STRICT });
    const result = await writer(kit, 'teamrig open alpha --resume');
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
    assert.equal(rewrittenOf(result)?.['command'], `teamrig result ${CALL} --session lead`);
    assert.ok(await kept(kit), 'the run is kept under the call id');
  });

  it("opens a writing session whose pinned network is off, as the caller's is", async () => {
    const kit = await treeHarness({ open: { restriction: { sandbox: 'workspace-write', approval: 'never', network: false } } });
    const result = await writer(kit, 'teamrig open alpha');
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
  });

  it("starts the session on its caller's own host, the one the hook's line names (D2)", async () => {
    const shippedHosts = { 'claude-code': shippedHost(SANDBOXED_HOST), 'antigravity-cli': shippedHost(SANDBOXED_HOST) };
    /** The tab line the writer's `open alpha` started, from a hook line carrying `hookArgs`. */
    async function tabLine(hookArgs: readonly string[]): Promise<string> {
      const kit = await treeHarness({ open: STRICT, hosts: ['claude-code', 'antigravity-cli'] });
      const processes = new FakeProcesses().onStart('wt.exe', { kind: 'started', end: 'exited' });
      const result = await writer(kit, 'teamrig open alpha', { hookArgs, processes, platform: 'win32', shippedHosts, probe: new FakePathProbe({ folders: [APP] }) });
      assert.equal(decisionOf(result), 'allow', reasonOf(result));
      // On Windows the tab starts through the keep-focus launcher, run with no window, which carries the tab's line in its env.
      return processes.ranHidden[0]?.env['TEAMRIG_KEEP_FOCUS_ARGS'] ?? '';
    }
    assert.match(await tabLine(['--host', 'antigravity-cli']), / launch alpha .*--host antigravity-cli /);
    assert.doesNotMatch(await tabLine([]), /--host antigravity-cli/);
  });

  it('opens a session of a team directly under the caller, by its own restriction', async () => {
    const kit = await treeHarness();
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], open: STRICT }));
    const result = await writer(kit, 'teamrig open web/front');
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
  });

  it('refuses a session that would start looser than the caller, or under what the AI CLI leaves unpinned, running nothing', async () => {
    const cases = [
      { open: { restriction: { sandbox: 'none', approval: 'never' } }, reason: /looser than this one: its sandbox none is looser than the caller's workspace-write/ },
      { open: { restriction: {} }, reason: /its sandbox is left to the AI CLI's own config/ },
      { open: { restriction: { sandbox: 'read-only' } }, reason: /its approval is left to the AI CLI's own config/ },
      // The caller's network is off, so a writing sandbox whose network is left unpinned fails closed.
      { open: { restriction: { sandbox: 'workspace-write', approval: 'never' } }, reason: /its network is left to the AI CLI's own config/ },
      { open: { restriction: { sandbox: 'workspace-write', approval: 'never', network: true } }, reason: /its network on is looser than the caller's off/ },
      { open: { restriction: { ...STRICT.restriction, sessions: { alpha: { sandbox: 'none' } } } }, reason: /its sandbox none is looser/ },
    ];
    for (const { open, reason } of cases) {
      const kit = await treeHarness({ open });
      const result = await writer(kit, 'teamrig open alpha');
      assert.equal(decisionOf(result), 'deny', JSON.stringify(open));
      assert.match(reasonOf(result), reason, JSON.stringify(open));
      assert.equal(await kept(kit), false, 'nothing ran');
    }
  });

  it('refuses a worker, a second session and a flag off the list (D1, D5)', async () => {
    const kit = await treeHarness({ open: STRICT });
    const worker = await writer(kit, 'teamrig open bravo', { env: { TEAMRIG_SESSION: 'alpha', CLAUDECODE: '1' } });
    assert.match(reasonOf(worker), /for a team's lead only/);
    assert.match(reasonOf(await writer(kit, 'teamrig open alpha bravo')), /open takes one session/);
    assert.match(reasonOf(await writer(kit, 'teamrig open')), /open takes one session/);
    for (const flag of ['--prompt "Go"', `--project ${APP}`]) {
      const result = await writer(kit, `teamrig open alpha ${flag}`);
      assert.equal(decisionOf(result), 'deny', flag);
      assert.match(reasonOf(result), /open takes no --pro/, flag);
    }
    assert.equal(await kept(kit), false);
  });

  it("refuses a session of a team not directly under the caller's, or one not on the team", async () => {
    const kit = await treeHarness({ open: STRICT });
    await kit.files.write(teamConfigOf('blog'), formatConfig({ configVersion: 1, team: { id: 'blog' }, sessions: ['lead'], roles: { lead: 'lead' }, open: STRICT }));
    await kit.files.write(teamConfigOf('ui'), formatConfig({ ...SUB_TEAMS['ui'], open: STRICT }));
    for (const target of ['ui/pixel', 'blog/lead', 'gone/lead']) {
      const result = await writer(kit, `teamrig open ${target}`);
      assert.equal(decisionOf(result), 'deny', target);
      assert.match(reasonOf(result), /is not a team directly under app/, target);
    }
    assert.match(reasonOf(await writer(kit, 'teamrig open zulu')), /zulu is not a session on this team/);
    assert.equal(await kept(kit), false);
  });
});

describe('the sandbox writer: bootstrap (T6012 W2, D4)', () => {
  const WEB = join(KIT, 'teams', 'web');
  const WEB_CONFIG = join(WEB, 'config.json');
  const FRESH = resolve('/', 'work', 'fresh');
  const LOOSE = resolve('/', 'work', 'loose');
  const HOME = resolve('/', 'work', 'home');
  const folders = [APP, join(APP, '.git'), FRESH, LOOSE, HOME];
  const options = { probe: new FakePathProbe({ folders }), env: { CLAUDECODE: '1' } } as const;
  const CREATE = 'teamrig team create web --sessions lead,ui';
  const MARKS = join(WEB, 'state', 'inbox-marks.jsonl');

  /** A folder tied to no team: no team config, no pointer. */
  const unbound = (): CliHarness => new CliHarness(null, null);

  /** Files where another process creates team web, with the same sessions, once the hook has found it missing. */
  class ConfigRace extends MemoryFiles {
    private reads = 0;
    private readonly config: string;
    constructor(config: string) {
      super({});
      this.config = config;
    }
    override async read(path: string): Promise<string | undefined> {
      if (path === WEB_CONFIG && (this.reads += 1) === 2) {
        await super.write(WEB_CONFIG, this.config);
      }
      return super.read(path);
    }
  }

  /** The config the writer's `team create web` writes, under its caller's restriction, made in a harness of its own. */
  async function webConfig(): Promise<string> {
    const other = unbound();
    await other.run(['team', 'create', 'web', '--sessions', 'lead,ui', '--sandbox', 'workspace-write', '--approval', 'never', '--network', 'off'], { probe: options.probe, host: SANDBOXED_HOST });
    return (await other.files.read(WEB_CONFIG)) ?? '';
  }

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

  it("gives the new team its maker's own sandbox, approval and network as its open.restriction (E2)", async () => {
    const kit = unbound();
    const result = await writer(kit, CREATE, options);
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
    assert.deepEqual(await openOf(kit, WEB_CONFIG), { restriction: { sandbox: 'workspace-write', approval: 'never', network: false } });
  });

  it('refuses a maker whose approval the order cannot rank, making and binding no team', async () => {
    const kit = unbound();
    const result = await writer(kit, CREATE, { ...options, host: hostReadingRestriction(() => ({ ...SANDBOXED, approval: 'granular' }), PASSED) });
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /the caller's approval granular is not one teamrig can rank/);
    assert.deepEqual([await kit.files.read(WEB_CONFIG), await kit.files.read(MARKS)], [undefined, undefined]);
  });

  it('refuses a line that sets the sandbox itself, making no team (E6)', async () => {
    const kit = unbound();
    const result = await writer(kit, `${CREATE} --sandbox none`, options);
    assert.equal(decisionOf(result), 'deny');
    assert.equal(await kit.files.read(WEB_CONFIG), undefined);
  });

  it("refuses with the run's words on a host that cannot pass the maker's restriction, binding nothing", async () => {
    const kit = unbound();
    const result = await writer(kit, CREATE, { ...options, host: SANDBOXLESS_HOST });
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /bound this tab to no team\. It printed:\n.*cannot start a session under/s);
    assert.deepEqual([await kit.files.read(WEB_CONFIG), await kit.files.read(MARKS)], [undefined, undefined]);
  });

  it('refuses a maker on a host that ranks none of its approvals, or passes none, making and binding no team (T7504)', async () => {
    for (const host of [UNRANKING_HOST, UNPASSING_HOST]) {
      const kit = unbound();
      const result = await writer(kit, CREATE, { ...options, host });
      assert.equal(decisionOf(result), 'deny');
      assert.match(reasonOf(result), /the caller's approval never is not one teamrig can rank/);
      assert.deepEqual([await kit.files.read(WEB_CONFIG), await kit.files.read(MARKS)], [undefined, undefined]);
    }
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

  it('hands a bootstrap a resident teamrig answers back before it makes the team, so the client alone makes it (T8057)', async () => {
    const kit = unbound();
    const served = await servedWriter(kit, CREATE, options);
    assert.deepEqual([served.handedBack, rewrittenOf(served.result)], [1, undefined]);
    assert.deepEqual([await kit.files.read(WEB_CONFIG), await kit.files.read(MARKS)], [undefined, undefined]);
    const own = await writer(kit, CREATE, options);
    assert.equal(decisionOf(own), 'allow', reasonOf(own));
    assert.notEqual(await kit.files.read(WEB_CONFIG), undefined);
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

  it('refuses a team another process made between the check and the run, binding nothing (N2)', async () => {
    const files = new ConfigRace(await webConfig());
    const result = await writer(unbound(), CREATE, { ...options, files });
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /already exists at .*--new creates a team only where none is/);
    assert.equal(await files.read(MARKS), undefined, 'the tab is bound to no lead');
    assert.equal(await files.read(join(WEB, 'state', 'results', 'lead', `${CALL}.json`)), undefined);
  });

  it('refuses a tab bound to a worker of another team in an untied folder, writing no config, pointer or mark (N1)', async () => {
    const kit = new CliHarness(TEAM);
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
    await kit.files.remove(POINTER);
    const result = await writer(kit, CREATE, options);
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /already bound to app\/alpha/);
    assert.deepEqual(
      [await kit.files.read(WEB_CONFIG), await kit.files.read(POINTER), await kit.files.read(MARKS)],
      [undefined, undefined, undefined],
    );
  });

  it('refuses a tab already the lead of a team it made, so it never makes a second (N1)', async () => {
    const kit = unbound();
    await writer(kit, CREATE, options);
    await kit.files.remove(POINTER);
    const result = await writer(kit, 'teamrig team create shop --sessions lead,api', { ...options, id: 'toolu_02' });
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /already bound to web\/lead/);
    assert.equal(await kit.files.read(join(KIT, 'teams', 'shop', 'config.json')), undefined);
  });

  it('refuses while a team config that does not read could hold the binding, making no team (N1)', async () => {
    const kit = unbound();
    await kit.files.write(join(KIT, 'teams', 'old', 'config.json'), '{ not json');
    const result = await writer(kit, CREATE, options);
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /maybe team old, whose config does not read/);
    assert.equal(await kit.files.read(WEB_CONFIG), undefined);
  });

  it('refuses a --lead whose session name another team holds, binding nothing (D4)', async () => {
    const kit = unbound();
    // web's x-boss and web-x's boss share the machine-wide session name web-x-boss.
    await kit.run(['team', 'create', 'web-x', '--sessions', 'boss,api', '--lead', 'boss', '--project', FRESH], { probe: options.probe });
    const result = await writer(kit, 'teamrig team create web --sessions ui --lead x-boss', options);
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result), /already used by web-x\/boss/);
    assert.deepEqual([await kit.files.read(WEB_CONFIG), await kit.files.read(MARKS)], [undefined, undefined]);
  });

  it("ties the folder the call runs in, not the host's project folder (N3)", async () => {
    const kit = unbound();
    const result = await writer(kit, CREATE, { ...options, host: sandboxedStartedIn(FRESH) });
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
    assert.match((await kit.files.read(POINTER)) ?? '', /"web"/);
    assert.equal(await kit.files.read(join(FRESH, '.teamrig.json')), undefined);
  });

  it('takes an empty folder that is no git repository (N3)', async () => {
    const kit = unbound();
    const result = await writer(kit, CREATE, { ...options, cwd: FRESH });
    assert.equal(decisionOf(result), 'allow', reasonOf(result));
    assert.match((await kit.files.read(join(FRESH, '.teamrig.json'))) ?? '', /"web"/);
  });

  for (const [what, cwd, why] of [
    ['the user home', HOME, /the user home, a folder above it or a drive root/],
    ['a folder above the user home', resolve('/', 'work'), /the user home, a folder above it or a drive root/],
    ['a drive root', resolve('/'), /the user home, a folder above it or a drive root/],
    ['a folder that is neither a git top folder nor empty', LOOSE, /neither a git repository's top folder nor an empty folder/],
  ] as const) {
    it(`refuses ${what} before anything runs, making no team (N3)`, async () => {
      const kit = unbound();
      await kit.files.write(join(LOOSE, 'notes.txt'), 'kept\n');
      const result = await writer(kit, CREATE, { ...options, cwd, userHome: HOME });
      assert.equal(decisionOf(result), 'deny');
      assert.match(reasonOf(result), why);
      assert.equal(await kit.files.read(WEB_CONFIG), undefined);
    });
  }
});

describe('resultLine', () => {
  it('reads the result by the program the model ran, quoted for its shell', () => {
    assert.equal(resultLine('bash', 'teamrig', 'c1', 'lead'), 'teamrig result c1 --session lead');
    assert.equal(resultLine('bash', '/k/bin/teamrig', 'c1', 'lead'), "'/k/bin/teamrig' result c1 --session lead");
    assert.equal(resultLine('powershell', 'C:/k/bin/teamrig.cmd', 'c1', 'lead'), "& 'C:/k/bin/teamrig.cmd' result c1 --session lead");
  });
});

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import type { SessionRestriction } from '../../ports/host/index.ts';
import type { PathProbe } from '../../core/path-probe.ts';
import { APP, CLAUDE_SESSION, CliHarness, KIT, TEAM, TEAM_HOME, type CliResult } from '../../testing/cli-harness.ts';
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

describe('resultLine', () => {
  it('reads the result by the program the model ran, quoted for its shell', () => {
    assert.equal(resultLine('bash', 'teamrig', 'c1', 'lead'), 'teamrig result c1 --session lead');
    assert.equal(resultLine('bash', '/k/bin/teamrig', 'c1', 'lead'), "'/k/bin/teamrig' result c1 --session lead");
    assert.equal(resultLine('powershell', 'C:/k/bin/teamrig.cmd', 'c1', 'lead'), "& 'C:/k/bin/teamrig.cmd' result c1 --session lead");
  });
});

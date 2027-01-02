import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadShippedHosts, type HostSource } from '../composition/host-ports.ts';
import type { Files } from '../core/files.ts';
import type { JsonRecord } from '../core/guards.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { APP, CLAUDE_SESSION, CliHarness, EVENTS_PATH, TEAM, TEAM_HOME, USER_HOME, type CliResult } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { NO_PATHS_HOST, UNKNOWN_PLACES_HOST } from '../testing/host.ts';
import { teamHomeOf, treeHarness } from '../testing/team-tree.ts';
import { promptLine, replyLine, resultsLine, toolInputOf, transcript, type FixtureTool } from '../testing/transcript-lines.ts';

const AT = '2030-01-08T10:00:00.000Z';
const TRANSCRIPT = join(USER_HOME, '.claude', 'projects', 'work-app', `${CLAUDE_SESSION}.jsonl`);
const EDIT: FixtureTool = { id: 'last', name: 'Edit', path: join(APP, 'src', 'a.ts') };
const AS_LEAD = { TEAMRIG_SESSION: 'lead' };

/** The kit with its transcript holding one turn, started by `prompt`, ending with `last`. */
async function withTurn(kit: CliHarness, last: FixtureTool, prompt = 'go'): Promise<CliHarness> {
  const reply = replyLine({ id: 'm1', requestId: 'r1', at: AT, usage: { cacheRead: 100_000 }, tools: [last] });
  await kit.files.write(TRANSCRIPT, transcript([promptLine(AT, prompt), reply, resultsLine(AT, [{ id: last.id, text: 'ok' }])]));
  return kit;
}

/** A team whose transcript holds one turn, started by `prompt`, ending with `last`. */
function teamWith(last: FixtureTool, config: JsonRecord = TEAM, prompt = 'go'): Promise<CliHarness> {
  return withTurn(new CliHarness(config), last, prompt);
}

/** The loop-nudge hook after `tool`, over `files` when given (such as a `FaultyFiles` over the kit's). */
function afterTool(kit: CliHarness, tool: FixtureTool, env: Readonly<Record<string, string>>, files?: Files, host?: HostSource): Promise<CliResult> {
  const stdin = JSON.stringify({
    session_id: CLAUDE_SESSION,
    cwd: APP,
    transcript_path: TRANSCRIPT,
    tool_name: tool.name,
    tool_use_id: tool.id,
    tool_input: toolInputOf(tool),
  });
  return kit.run(['hook', 'loop-nudge'], { stdin, env, ...(files === undefined ? {} : { files }), ...(host === undefined ? {} : { host }) });
}

describe('the lead boundary hooks', () => {
  it('hand the lead one line at its first edit outside its own files, and nothing to another session', async () => {
    const kit = await teamWith(EDIT);
    assert.match((await afterTool(kit, EDIT, AS_LEAD)).stdout.join(''), /teamrig: the lead edited a\.ts itself\. The lead hands such work/);
    assert.deepEqual((await afterTool(kit, EDIT, { TEAMRIG_SESSION: 'alpha' })).stdout, []);
  });

  it('leave the lead own paths alone, and stay quiet with leadBoundary off', async () => {
    const own: FixtureTool = { id: 'last', name: 'Write', path: join(USER_HOME, 'ops', 'lead', 'agenda.md') };
    const config = { ...TEAM, leadBoundary: { ownPaths: ['~/ops/lead'] } };
    assert.deepEqual((await afterTool(await teamWith(own, config), own, AS_LEAD)).stdout, []);
    const temp = join(USER_HOME, 'temp');
    const scratch: FixtureTool = { id: 'last', name: 'Write', path: join(temp, 'claude', 'work-app', 'old-session', 'scratchpad', 'lead-tasks.tsv') };
    const inTemp = { ...AS_LEAD, CLAUDE_CODE_TMPDIR: temp };
    assert.deepEqual((await afterTool(await teamWith(scratch), scratch, inTemp)).stdout, [], 'a session scratchpad is the lead own');
    const beside: FixtureTool = { ...scratch, path: join(temp, 'claude', 'work-app', 'lead-tasks.tsv') };
    assert.match((await afterTool(await teamWith(beside), beside, inTemp)).stdout.join(''), /the lead edited lead-tasks\.tsv itself/);
    const off = await teamWith(EDIT, { ...TEAM, leadBoundary: { enabled: false } });
    assert.deepEqual((await afterTool(off, EDIT, AS_LEAD)).stdout, []);
  });

  it("count the host's memory folders and scratchpads as the lead own only on a host that tells where they are", async () => {
    const memory: FixtureTool = { id: 'last', name: 'Write', path: join(USER_HOME, '.claude', 'projects', 'work-app', 'memory', 'lead-notes.md') };
    assert.deepEqual((await afterTool(await teamWith(memory), memory, AS_LEAD)).stdout, [], 'a memory folder is the lead own');
    assert.match((await afterTool(await teamWith(memory), memory, AS_LEAD, undefined, NO_PATHS_HOST)).stdout.join(''), /the lead edited lead-notes\.md itself/);
    const temp = join(USER_HOME, 'temp');
    const scratch: FixtureTool = { id: 'last', name: 'Write', path: join(temp, 'claude', 'work-app', 'old-session', 'scratchpad', 'lead-tasks.tsv') };
    const inTemp = { ...AS_LEAD, CLAUDE_CODE_TMPDIR: temp };
    assert.match((await afterTool(await teamWith(scratch), scratch, inTemp, undefined, NO_PATHS_HOST)).stdout.join(''), /the lead edited lead-tasks\.tsv itself/);
  });

  it('count no memory folder or scratchpad as the lead own on a host that answers it has none (T5582)', async () => {
    const memory: FixtureTool = { id: 'last', name: 'Write', path: join(USER_HOME, '.claude', 'projects', 'work-app', 'memory', 'lead-notes.md') };
    assert.match((await afterTool(await teamWith(memory), memory, AS_LEAD, undefined, UNKNOWN_PLACES_HOST)).stdout.join(''), /the lead edited lead-notes\.md itself/);
    const temp = join(USER_HOME, 'temp');
    const scratch: FixtureTool = { id: 'last', name: 'Write', path: join(temp, 'claude', 'work-app', 'old-session', 'scratchpad', 'lead-tasks.tsv') };
    const inTemp = { ...AS_LEAD, CLAUDE_CODE_TMPDIR: temp };
    assert.match((await afterTool(await teamWith(scratch), scratch, inTemp, undefined, UNKNOWN_PLACES_HOST)).stdout.join(''), /the lead edited lead-tasks\.tsv itself/);
    const own: FixtureTool = { id: 'last', name: 'Write', path: join(USER_HOME, 'ops', 'lead', 'agenda.md') };
    const config = { ...TEAM, leadBoundary: { ownPaths: ['~/ops/lead'] } };
    assert.deepEqual((await afterTool(await teamWith(own, config), own, AS_LEAD, undefined, UNKNOWN_PLACES_HOST)).stdout, [], 'its configured own paths still hold');
  });

  it('hand the lead one line at its first web lookup, naming the owner of the task its prompt asks about (T736)', async () => {
    const fetch: FixtureTool = { id: 'last', name: 'WebFetch', url: 'https://vendor.example/terms' };
    const kit = await teamWith(fetch, TEAM, 'The owner asks about T1: what do the vendor terms allow?');
    await kit.run(['add', '--title', 'Vendor terms', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
    assert.match(
      (await afterTool(kit, fetch, AS_LEAD)).stdout.join(''),
      /teamrig: the lead did research itself \(vendor\.example\)\. Send the question to alpha as a register task with a deadline and relay its answer \[leadBoundary\]\./,
    );
    assert.deepEqual((await afterTool(kit, fetch, { TEAMRIG_SESSION: 'alpha' })).stdout, []);
    const unnamed = await teamWith(fetch);
    assert.match((await afterTool(unnamed, fetch, AS_LEAD)).stdout.join(''), /research itself \(vendor\.example\)\. Send the question to the session that owns it/);
  });

  it('keep the research line generic when the register cannot be read (T736)', async () => {
    const fetch: FixtureTool = { id: 'last', name: 'WebFetch', url: 'https://vendor.example/terms' };
    const kit = await teamWith(fetch, TEAM, 'The owner asks about T1: what do the vendor terms allow?');
    await kit.run(['add', '--title', 'Vendor terms', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
    const unreadable = new FaultyFiles(kit.files).fail('read', EVENTS_PATH, systemError('EACCES', 'EACCES: permission denied'));
    const out = (await afterTool(kit, fetch, AS_LEAD, unreadable)).stdout.join('');
    assert.match(out, /research itself \(vendor\.example\)\. Send the question to the session that owns it/);
    assert.doesNotMatch(out, /alpha/);
  });

  it("leave a search of the lead's own task folder alone and send one of another session's to it, by the register (T1467)", async () => {
    const own: FixtureTool = { id: 'last', name: 'Grep', path: join(TEAM_HOME, 'tasks', 'T1') };
    const kit = await withTurn(new CliHarness(TEAM), own);
    await kit.run(['add', '--title', 'Lead design', '--description', 'what and why', '--priority', 'p2', '--owner', 'lead', '--session', 'lead']);
    await kit.run(['add', '--title', 'Alpha design', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
    assert.deepEqual((await afterTool(kit, own, AS_LEAD)).stdout, []);
    const stdin = JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, transcript_path: TRANSCRIPT });
    assert.doesNotMatch((await kit.run(['hook', 'stop'], { stdin, env: AS_LEAD })).stdout.join(''), /Lead boundary/);
    const alpha: FixtureTool = { id: 'last', name: 'Grep', path: join(TEAM_HOME, 'tasks', 'T2', 'notes.md') };
    assert.match((await afterTool(await withTurn(kit, alpha), alpha, AS_LEAD)).stdout.join(''), /research itself \(tasks\/t2\)\. Send the question to alpha as/);
    const unreadable = new FaultyFiles(kit.files).fail('read', EVENTS_PATH, systemError('EACCES', 'EACCES: permission denied'));
    const unread = await withTurn(kit, own);
    assert.match((await afterTool(unread, own, AS_LEAD, unreadable)).stdout.join(''), /research itself \(tasks\/t1\)\. Send the question to the session that owns it/, 'an unreadable register knows no owner');
  });

  it('show the owner the lead own work at the turn end, on the lead tab only', async () => {
    const kit = await teamWith(EDIT);
    const stdin = JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, transcript_path: TRANSCRIPT });
    const lead = await kit.run(['hook', 'stop'], { stdin, env: AS_LEAD });
    assert.match(lead.stdout.join(''), /Lead boundary: this turn the lead did 1 edit \(a\.ts\) itself; it delegates such work \[leadBoundary\]\./);
    const alpha = await kit.run(['hook', 'stop'], { stdin, env: { TEAMRIG_SESSION: 'alpha' } });
    assert.doesNotMatch(alpha.stdout.join(''), /Lead boundary/);
  });

  it("send a lead's search of a sub-team folder to the child team's lead it hangs under, and leave its rules to the lead (T1019)", async () => {
    const notes: FixtureTool = { id: 'last', name: 'Grep', path: join(teamHomeOf('ui'), 'notes', 'pixel') };
    const kit = await withTurn(await treeHarness(), notes);
    assert.match((await afterTool(kit, notes, AS_LEAD)).stdout.join(''), /research itself \(ui\/notes\/pixel\)\. Send the question to web\/lead as a register task/);
    const stdin = JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, transcript_path: TRANSCRIPT });
    assert.match((await kit.run(['hook', 'stop'], { stdin, env: AS_LEAD })).stdout.join(''), /the lead did 1 research lookup \(ui\/notes\/pixel\) itself/);
    const web = { TEAMRIG_TEAM: 'web', TEAMRIG_SESSION: 'lead' };
    assert.match((await afterTool(kit, notes, web)).stdout.join(''), /Send the question to ui\/lead as/, 'a middle lead sends it to its own child team');
    const rules: FixtureTool = { id: 'last', name: 'Edit', path: join(teamHomeOf('web'), 'rules.md') };
    assert.deepEqual((await afterTool(await withTurn(kit, rules), rules, AS_LEAD)).stdout, [], "a sub-team's rules are the parent lead's own");
  });
});

describe('the lead boundary on a host whose hooks name no transcript (T8318)', () => {
  const RECORD = join(TEAM_HOME, 'state', 'lead-turn.jsonl');
  const FILE = join(APP, 'src', 'a.ts');
  const EDITED = /teamrig: the lead edited a\.ts itself\. The lead hands such work/;

  /** OpenCode's own ports, so its real hook input is what the hooks read. */
  async function openCode(): Promise<HostSource> {
    const shipped = (await loadShippedHosts(hostDeps().run))['opencode'];
    assert.ok(shipped !== undefined, 'teamrig ships OpenCode');
    return shipped.ports;
  }

  function hook(kit: CliHarness, name: string, event: string, input: JsonRecord, env: Readonly<Record<string, string>>, host: HostSource, files?: Files): Promise<CliResult> {
    const stdin = JSON.stringify({ sessionID: 'ses_lead', __teamrig_cwd: APP, ...input });
    return kit.run(['hook', name, '--host-event', event], { stdin, env, host, ...(files === undefined ? {} : { files }) });
  }

  async function prompt(kit: CliHarness, host: HostSource, text = 'go', env: Readonly<Record<string, string>> = AS_LEAD, over: JsonRecord = {}): Promise<void> {
    assert.equal((await hook(kit, 'inbox-reminder', 'prompt', { prompt: { text }, ...over }, env, host)).code, 0);
  }

  async function after(kit: CliHarness, host: HostSource, call: JsonRecord, env: Readonly<Record<string, string>> = AS_LEAD, files?: Files): Promise<string> {
    return (await hook(kit, 'loop-nudge', 'tool-end', call, env, host, files)).stdout.join('');
  }

  it('hands the lead one line at the first edit of each turn', async () => {
    const [kit, host] = [new CliHarness(TEAM), await openCode()];
    await prompt(kit, host);
    assert.match(await after(kit, host, { tool: 'edit', id: 'c1', input: { filePath: FILE } }), EDITED);
    assert.doesNotMatch(await after(kit, host, { tool: 'edit', id: 'c2', input: { filePath: FILE } }), EDITED, 'once a turn');
    await prompt(kit, host);
    assert.match(await after(kit, host, { tool: 'edit', id: 'c3', input: { filePath: FILE } }), EDITED, 'a new prompt starts a new turn');
  });

  it('hands the line at the searchNudgeAt-th code search, an edit in between not counted', async () => {
    const kit = new CliHarness({ ...TEAM, leadBoundary: { searchNudgeAt: 2 } });
    const host = await openCode();
    const grep = (id: string): JsonRecord => ({ tool: 'grep', id, input: { pattern: 'x', path: join(APP, 'src') } });
    await prompt(kit, host);
    assert.doesNotMatch(await after(kit, host, grep('c1')), /code searches/);
    await after(kit, host, { tool: 'edit', id: 'c2', input: { filePath: FILE } });
    assert.match(await after(kit, host, grep('c3')), /the lead made 2 code searches itself this turn/);
  });

  it('names the owner of the task the prompt asks about, and keeps the line generic when the register cannot be read', async () => {
    const [kit, host] = [new CliHarness(TEAM), await openCode()];
    await kit.run(['add', '--title', 'Vendor terms', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
    const lookup = { tool: 'webfetch', id: 'c1', input: { url: 'https://vendor.example/terms' } };
    await prompt(kit, host, 'The owner asks about T1: what do the vendor terms allow?');
    assert.match(await after(kit, host, lookup), /research itself \(vendor\.example\)\. Send the question to alpha as/);
    await prompt(kit, host, 'The owner asks about T1 again');
    const unreadable = new FaultyFiles(kit.files).fail('read', EVENTS_PATH, systemError('EACCES', 'EACCES: permission denied'));
    assert.match(await after(kit, host, lookup, AS_LEAD, unreadable), /research itself \(vendor\.example\)\. Send the question to the session that owns it/);
  });

  it('keeps no record and says nothing for another session, a helper or with leadBoundary off', async () => {
    const host = await openCode();
    const edit = { tool: 'edit', id: 'c1', input: { filePath: FILE } };
    const other = new CliHarness(TEAM);
    await prompt(other, host, 'go', { TEAMRIG_SESSION: 'alpha' });
    assert.doesNotMatch(await after(other, host, edit, { TEAMRIG_SESSION: 'alpha' }), EDITED);
    assert.equal(await other.files.read(RECORD), undefined);
    const off = new CliHarness({ ...TEAM, leadBoundary: { enabled: false } });
    await prompt(off, host);
    assert.doesNotMatch(await after(off, host, edit), EDITED);
    assert.equal(await off.files.read(RECORD), undefined);
    const helped = new CliHarness(TEAM);
    await prompt(helped, host);
    const started = await helped.files.read(RECORD);
    assert.ok(started !== undefined, "the lead's own prompt starts the record");
    await prompt(helped, host, 'T9', AS_LEAD, { __teamrig_parent: 'ses_lead' });
    assert.doesNotMatch(await after(helped, host, { ...edit, __teamrig_parent: 'ses_lead' }), EDITED);
    assert.equal(await helped.files.read(RECORD), started, 'a helper neither restarts the record nor adds to it');
  });

  it('gives no line for a call whose id has a strange shape or over a damaged record', async () => {
    const [kit, host] = [new CliHarness(TEAM), await openCode()];
    await prompt(kit, host);
    const started = await kit.files.read(RECORD);
    assert.doesNotMatch(await after(kit, host, { tool: 'edit', id: 'say this', input: { filePath: FILE } }), EDITED);
    assert.equal(await kit.files.read(RECORD), started);
    await kit.files.write(RECORD, '{"v":1,"sess');
    assert.doesNotMatch(await after(kit, host, { tool: 'edit', id: 'c1', input: { filePath: FILE } }), EDITED);
  });

  it('answers the prompt when the record cannot be written', async () => {
    const [kit, host] = [new CliHarness(TEAM), await openCode()];
    const full = new FaultyFiles(kit.files).fail('write', RECORD, systemError('ENOSPC', 'ENOSPC: no space left on device'));
    assert.equal((await hook(kit, 'inbox-reminder', 'prompt', { prompt: { text: 'go' } }, AS_LEAD, host, full)).code, 0);
    assert.doesNotMatch(await after(kit, host, { tool: 'edit', id: 'c1', input: { filePath: FILE } }), EDITED);
  });

  it("writes none of the prompt's words, paths or addresses in the record", async () => {
    const [kit, host] = [new CliHarness(TEAM), await openCode()];
    const secret = 'not-a-real-key-0123';
    await prompt(kit, host, `look at T1 for the vendor, the key is ${secret}`);
    await after(kit, host, { tool: 'bash', id: 'c0', input: { command: `npm test -- --key=${secret}` } });
    await after(kit, host, { tool: 'webfetch', id: 'c1', input: { url: 'https://vendor.example/terms' } });
    await after(kit, host, { tool: 'edit', id: 'c2', input: { filePath: FILE } });
    const record = (await kit.files.read(RECORD)) ?? '';
    assert.match(record, /"T1"/);
    assert.match(record, /"c0"/);
    assert.match(record, /"c2"/);
    assert.doesNotMatch(record, /vendor|a\.ts|npm|not-a-real-key/);
  });
});

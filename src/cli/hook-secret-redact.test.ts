import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DOCS_BUILT_HOOK_INPUTS } from '../adapters/hosts/antigravity-cli/testing/hook-inputs.ts';
import { loadShippedHosts } from '../composition/host-ports.ts';
import { formatConfig } from '../config/load.ts';
import { isRecord } from '../core/guards.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { readEvents } from '../register/snapshot.ts';
import { SECRET_INCIDENTS_FORMAT } from '../secret-guard/incidents.ts';
import { APP, CLAUDE_SESSION, CliHarness, contextOf, EVENTS_PATH, TEAM, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';
import { holdFileLock } from '../testing/held-file-lock.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { SUB_TEAMS, teamConfigOf, teamHomeOf, teamInboxOf, treeHarness } from '../testing/team-tree.ts';
import { EXIT } from './runtime.ts';

const TOKEN = ['gh', 'p_', 'a1'.repeat(18)].join('');
const PASSWORD = ['s3', 'cret', 'Value9'].join('');
const INCIDENTS = join(TEAM_HOME, 'state', 'secret-incidents.jsonl');
const REVIEWED = { ...TEAM, roles: { lead: 'lead', securityReviewer: 'bravo' } };
const AS_ALPHA = { env: { TEAMRIG_SESSION: 'alpha' } };
const DAY_MS = 24 * 60 * 60 * 1000;

const TRANSCRIPT = join('/', 'projects', 'app', 'session.jsonl');

/** The payload's fields that name the call: its id and the session's transcript. */
const CALL: Readonly<Record<string, string>> = { tool_use_id: 'toolu_01', transcript_path: TRANSCRIPT };

/** A Bash call's PostToolUse payload from the harness's Claude Code session in the project folder, `call` naming it. */
function ran(stdout: string, call: Readonly<Record<string, string>> = CALL): string {
  return JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, ...call, tool_name: 'Bash', tool_input: { command: 'run it' }, tool_response: { stdout, stderr: '', interrupted: false, isImage: false } });
}

/** The incident line's fields that name the call `ran` made by default. */
const CALL_FIELDS = { toolUseId: 'toolu_01', transcript: TRANSCRIPT };

/** The line for the model, after checking the run redacted its result. */
function lineOf(result: CliResult): string {
  assert.equal(result.code, EXIT.ok);
  assert.ok(!(result.stdout[0] ?? '').includes(TOKEN), 'the result still holds the token');
  return contextOf(result);
}

const leakLine = (rotation: string, kinds: string = 'GitHub token'): string =>
  `teamrig: this result held a secret (${kinds}); it was redacted before you saw it. Treat it as leaked: ${rotation} Do not print it again.`;

/** The tasks a register's events created: id, owner, creator, priority and title. */
function createdIn(events: string | undefined): readonly (readonly [string, string, string, number, string])[] {
  return readEvents(events ?? '').events.flatMap((event) => (event.type === 'create' ? [[event.id, event.task.owner, event.by, event.task.priority, event.task.title] as const] : []));
}

/** The incident log's lines, parsed. */
function incidentsIn(text: string | undefined): readonly unknown[] {
  return (text ?? '').split('\n').filter((line) => line !== '').map((line): unknown => JSON.parse(line));
}

describe('teamrig hook secret-redact: rotation tasks', () => {
  it("files a task for the team's security reviewer, tells it, and names the task to the model", async () => {
    const kit = new CliHarness(REVIEWED);
    const result = await kit.run(['hook', 'secret-redact'], { stdin: ran(`token ${TOKEN}`), ...AS_ALPHA });
    assert.deepEqual(JSON.parse(result.stdout[0] ?? ''), {
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        updatedToolOutput: { stdout: 'token [redacted GitHub token]', stderr: '', interrupted: false, isImage: false },
        additionalContext: leakLine('bravo rotates it in T1.'),
      },
    });
    assert.deepEqual(createdIn(kit.files.get(EVENTS_PATH)), [['T1', 'bravo', 'alpha', 1, 'Rotate the GitHub token a Bash result showed alpha on 2030-01-08']]);
    assert.equal(kit.files.get(teamInboxOf('app', 'bravo')), '- 2030-01-08 10:00 alpha: T1 is yours (p1): Rotate the GitHub token a Bash result showed alpha on 2030-01-08\n');
    assert.deepEqual(incidentsIn(kit.files.get(INCIDENTS)), [{ v: SECRET_INCIDENTS_FORMAT, at: '2030-01-08T10:00:00.000Z', session: 'alpha', tool: 'Bash', ...CALL_FIELDS, kind: 'GitHub token', task: 'T1' }]);
    for (const path of [EVENTS_PATH, INCIDENTS, teamInboxOf('app', 'bravo')]) {
      assert.ok(!(kit.files.get(path) ?? '').includes(TOKEN), `${path} holds the token`);
    }
  });

  it("redacts an MCP tool's answer in its own shape, a list of content blocks or JSON text (T6252)", async () => {
    const kit = new CliHarness(REVIEWED);
    const mcp = (tool_response: unknown): string =>
      JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, ...CALL, hook_event_name: 'PostToolUse', tool_name: 'mcp__notes__read', mcp_server: 'notes', tool_input: {}, tool_response });
    const listed = await kit.run(['hook', 'secret-redact'], { stdin: mcp([{ type: 'text', text: `token ${TOKEN}` }]), ...AS_ALPHA });
    const listReply: unknown = JSON.parse(listed.stdout[0] ?? '');
    assert.ok(isRecord(listReply) && isRecord(listReply['hookSpecificOutput']));
    assert.deepEqual(listReply['hookSpecificOutput']['updatedToolOutput'], [{ type: 'text', text: 'token [redacted GitHub token]' }]);
    const text = await kit.run(['hook', 'secret-redact'], { stdin: mcp(JSON.stringify({ token: TOKEN })), ...AS_ALPHA });
    const textReply: unknown = JSON.parse(text.stdout[0] ?? '');
    assert.ok(isRecord(textReply) && isRecord(textReply['hookSpecificOutput']));
    assert.equal(textReply['hookSpecificOutput']['updatedToolOutput'], JSON.stringify({ token: '[redacted GitHub token]' }));
    assert.deepEqual(incidentsIn(kit.files.get(INCIDENTS)).map((line) => (isRecord(line) ? line['tool'] : undefined)), ['mcp__notes__read', 'mcp__notes__read']);
  });

  it("redacts a password field's value in a form dump and files its rotation task", async () => {
    const kit = new CliHarness(REVIEWED);
    const result = await kit.run(['hook', 'secret-redact'], { stdin: ran(`INPUT|text|u|user|carl\nINPUT|password|pw|pass|${PASSWORD}\n`), ...AS_ALPHA });
    assert.deepEqual(JSON.parse(result.stdout[0] ?? ''), {
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        updatedToolOutput: { stdout: 'INPUT|text|u|user|carl\nINPUT|password|pw|pass|[redacted value of a password field]\n', stderr: '', interrupted: false, isImage: false },
        additionalContext: leakLine('bravo rotates it in T1.', 'value of a password field'),
      },
    });
    for (const path of [EVENTS_PATH, INCIDENTS, teamInboxOf('app', 'bravo')]) {
      assert.ok(!(kit.files.get(path) ?? '').includes(PASSWORD), `${path} holds the password`);
    }
  });

  it("names a URL credential's account in the task and the incident line, never the value, port, path or query", async () => {
    const kit = new CliHarness(REVIEWED);
    lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(`remote https://app:${PASSWORD}@git.Example.com:8443/o/r.git?ref=main`), ...AS_ALPHA }));
    const descriptions = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.flatMap((event) => (event.type === 'create' ? [event.task.description ?? ''] : []));
    assert.equal(descriptions.length, 1);
    assert.match(descriptions[0] ?? '', /found a credentials in a URL \(login app at example\.com\) in a Bash result of session alpha/);
    assert.deepEqual(incidentsIn(kit.files.get(INCIDENTS)), [
      { v: SECRET_INCIDENTS_FORMAT, at: '2030-01-08T10:00:00.000Z', session: 'alpha', tool: 'Bash', ...CALL_FIELDS, kind: 'credentials in a URL', accounts: ['login app at example.com'], task: 'T1' },
    ]);
    for (const path of [EVENTS_PATH, INCIDENTS]) {
      assert.ok(!(kit.files.get(path) ?? '').includes(PASSWORD), `${path} holds the password`);
    }
  });

  it('files one task per kind, and gives a lead without a reviewer its own task without a line', async () => {
    const kit = new CliHarness();
    const line = lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(`${TOKEN} DB_PASSWORD=${PASSWORD}`), env: { TEAMRIG_SESSION: 'lead' } }));
    assert.equal(line, leakLine('lead rotates it in T1, T2.', 'GitHub token, value of a secret variable'));
    assert.deepEqual(createdIn(kit.files.get(EVENTS_PATH)).map(([id, owner]) => [id, owner]), [['T1', 'lead'], ['T2', 'lead']]);
    assert.equal(kit.files.get(teamInboxOf('app', 'lead')), undefined);
    assert.ok(!(kit.files.get(INCIDENTS) ?? '').includes(PASSWORD));
  });

  it("names the day's task again for the same kind and session, and files a new one the next day or for another session", async () => {
    const kit = new CliHarness(REVIEWED);
    const leak = (env: Record<string, string>): Promise<CliResult> => kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN), env });
    assert.equal(lineOf(await leak({ TEAMRIG_SESSION: 'alpha' })), leakLine('bravo rotates it in T1.'));
    assert.equal(lineOf(await leak({ TEAMRIG_SESSION: 'alpha' })), leakLine('bravo rotates it in T1.'));
    assert.equal(lineOf(await leak({ TEAMRIG_SESSION: 'lead' })), leakLine('bravo rotates it in T2.'));
    kit.clock.advance(DAY_MS);
    assert.equal(lineOf(await leak({ TEAMRIG_SESSION: 'alpha' })), leakLine('bravo rotates it in T3.'));
    assert.deepEqual(createdIn(kit.files.get(EVENTS_PATH)).map(([id]) => id), ['T1', 'T2', 'T3']);
    assert.equal(incidentsIn(kit.files.get(INCIDENTS)).length, 4);
  });

  it("files a new task the same day once the day's task is closed, so a real leak is not folded into a false positive", async () => {
    const kit = new CliHarness(REVIEWED);
    const leak = (): Promise<CliResult> => kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN), ...AS_ALPHA });
    assert.equal(lineOf(await leak()), leakLine('bravo rotates it in T1.'));
    assert.equal((await kit.run(['set', 'T1', '--status', 'dropped', '--note', 'a false positive', '--session', 'bravo'])).code, EXIT.ok);
    assert.equal(lineOf(await leak()), leakLine('bravo rotates it in T2.'));
    assert.equal(lineOf(await leak()), leakLine('bravo rotates it in T2.'));
    assert.deepEqual(createdIn(kit.files.get(EVENTS_PATH)).map(([id]) => id), ['T1', 'T2']);
  });

  it('files a new task when the task the log names is in no register', async () => {
    const kit = new CliHarness(REVIEWED);
    await kit.files.write(INCIDENTS, `${JSON.stringify({ v: 1, at: '2030-01-08T09:00:00.000Z', session: 'alpha', tool: 'Bash', kind: 'GitHub token', task: 'T9' })}\n`);
    assert.equal(lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN), ...AS_ALPHA })), leakLine('bravo rotates it in T1.'));
  });

  it("asks a reviewer in the team above for the task in that team's register, by its address", async () => {
    const kit = await treeHarness();
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], roles: { lead: 'lead', securityReviewer: 'app/bravo' } }));
    const line = lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN), env: { TEAMRIG_TEAM: 'web', TEAMRIG_SESSION: 'front' } }));
    assert.equal(line, leakLine('app/bravo rotates it in app/T1.'));
    assert.deepEqual(createdIn(kit.files.get(EVENTS_PATH)), [['T1', 'bravo', 'web/front', 1, 'Rotate the GitHub token a Bash result showed front on 2030-01-08']]);
    assert.match(kit.files.get(teamInboxOf('app', 'bravo')) ?? '', /web\/front: T1 is yours \(p1\)/);
    assert.deepEqual(incidentsIn(kit.files.get(join(teamHomeOf('web'), 'state', 'secret-incidents.jsonl'))).map((incident) => (incident instanceof Object && 'task' in incident ? incident.task : undefined)), ['app/T1']);
  });

  it("names the team above's task again while it is open there, and asks anew once it is closed", async () => {
    const kit = await treeHarness();
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], roles: { lead: 'lead', securityReviewer: 'app/bravo' } }));
    const leak = async (): Promise<string> => lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN), env: { TEAMRIG_TEAM: 'web', TEAMRIG_SESSION: 'front' } }));
    assert.equal(await leak(), leakLine('app/bravo rotates it in app/T1.'));
    assert.equal(await leak(), leakLine('app/bravo rotates it in app/T1.'));
    assert.equal((await kit.run(['set', 'T1', '--status', 'dropped', '--note', 'a false positive'], { env: { TEAMRIG_TEAM: 'app', TEAMRIG_SESSION: 'bravo' } })).code, EXIT.ok);
    assert.equal(await leak(), leakLine('app/bravo rotates it in app/T2.'));
  });

  it("redacts and asks the model to have the secret rotated when the tab's session is not known", async () => {
    const kit = new CliHarness(REVIEWED);
    const line = lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN) }));
    assert.equal(line, leakLine("ask bravo to rotate it with a register task (filing one failed: this tab's session is not known)."));
    assert.equal(kit.files.get(EVENTS_PATH), undefined);
    assert.deepEqual(incidentsIn(kit.files.get(INCIDENTS)), [{ v: SECRET_INCIDENTS_FORMAT, at: '2030-01-08T10:00:00.000Z', tool: 'Bash', ...CALL_FIELDS, kind: 'GitHub token' }]);
  });

  it("names a helper's call by the helper's id, and a call its payload does not name by nothing", async () => {
    const kit = new CliHarness(REVIEWED);
    lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN, { ...CALL, agent_id: 'a1b2' }), ...AS_ALPHA }));
    lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN, {}), ...AS_ALPHA }));
    assert.deepEqual(incidentsIn(kit.files.get(INCIDENTS)), [
      { v: SECRET_INCIDENTS_FORMAT, at: '2030-01-08T10:00:00.000Z', session: 'alpha', tool: 'Bash', ...CALL_FIELDS, agent: 'a1b2', kind: 'GitHub token', task: 'T1' },
      { v: SECRET_INCIDENTS_FORMAT, at: '2030-01-08T10:00:00.000Z', session: 'alpha', tool: 'Bash', kind: 'GitHub token', task: 'T1' },
    ]);
  });

  it('redacts and says why when the register refuses the task or another tab holds the incident lock', async () => {
    const kit = new CliHarness(REVIEWED);
    const files = new FaultyFiles(kit.files).fail('append', EVENTS_PATH, systemError('EACCES', 'EACCES: permission denied'));
    const refused = lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN), files, ...AS_ALPHA }));
    assert.match(refused, /Treat it as leaked: ask bravo to rotate it with a register task \(filing one failed: .*EACCES: permission denied.*\)\. Do not print it again\.$/);
    await holdFileLock(kit, join(TEAM_HOME, 'state', 'secret-incidents.lock'));
    const busy = lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN), ...AS_ALPHA }));
    assert.match(busy, /ask bravo to rotate it with a register task \(filing one failed: .+\)\./);
    assert.equal(createdIn(kit.files.get(EVENTS_PATH)).length, 0);
  });

  it("still names the task filed when its incident line cannot be written, and the day's next leak names the open copy", async () => {
    const kit = new CliHarness(REVIEWED);
    const files = new FaultyFiles(kit.files).fail('append', INCIDENTS, systemError('EACCES', 'EACCES: permission denied'));
    assert.equal(lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN), files, ...AS_ALPHA })), leakLine('bravo rotates it in T1.'));
    assert.equal(kit.files.get(INCIDENTS), undefined);
    const again = lineOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(TOKEN), ...AS_ALPHA }));
    assert.equal(again, leakLine('ask bravo to rotate it with a register task (filing one failed: T1 already tracks this (open, owner bravo)).'));
  });
});

describe('teamrig hook secret-redact: likely test fixtures (T5803)', () => {
  const ASSIGNED = 'literal value assigned to a secret-like name';
  const FAKE = ['fake', 'P4ssw0rd', 'Value9'].join('');
  const REAL = ['s3cret', 'P4ssw0rd', 'Value9'].join('');
  const SPEC = join(APP, 'src', 'login.spec.ts');
  const assigned = (value: string): string => `const login = { password: "${value}" };`;
  const fixtureNote = leakLine(
    'the literal value assigned to a secret-like name was masked as a likely test fixture read from a test file, so no task was filed; if it is a real secret, ask bravo for a rotation task.',
    ASSIGNED,
  );

  /** A hook payload, with the file its call read when it read one: a real Read only ever shows a file on the disk. */
  interface Call {
    readonly stdin: string;
    readonly read?: { readonly path: string; readonly content: string };
  }

  /** A Read call's PostToolUse payload: the file at `path`, as the model asked for it, holding `content`. */
  const readOf = (path: string, content: string): Call => ({
    stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, ...CALL, tool_name: 'Read', tool_input: { file_path: path }, tool_response: { type: 'text', file: { filePath: path, content, numLines: 1, startLine: 1, totalLines: 1 } } }),
    read: { path, content },
  });

  /** A Grep call's PostToolUse payload whose content output is `content`. */
  const grepOf = (content: string): Call => ({
    stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, ...CALL, tool_name: 'Grep', tool_input: { pattern: 'password', output_mode: 'content' }, tool_response: { mode: 'content', numFiles: 1, filenames: [], content, numLines: 1 } }),
  });

  /** The hook's run on `call` as alpha, with the file a Read showed put on the disk first, where the fixture judge resolves it. */
  const redact = async (kit: CliHarness, call: Call): Promise<CliResult> => {
    if (call.read !== undefined) {
      await kit.files.write(call.read.path, call.read.content);
    }
    return kit.run(['hook', 'secret-redact'], { stdin: call.stdin, ...AS_ALPHA });
  };

  /** The line for the model after a run that masked every value given, none of them left in its reply. */
  const maskedLine = (result: CliResult, ...values: readonly string[]): string => {
    assert.equal(result.code, EXIT.ok);
    for (const value of values) {
      assert.ok(!(result.stdout[0] ?? '').includes(value), 'the reply still holds a value');
    }
    return contextOf(result);
  };

  it('masks a marked short value a Read of a spec file showed, files no task and logs one fixture line', async () => {
    const kit = new CliHarness(REVIEWED);
    assert.equal(maskedLine(await redact(kit, readOf(SPEC, assigned(FAKE))), FAKE), fixtureNote);
    assert.equal(createdIn(kit.files.get(EVENTS_PATH)).length, 0);
    assert.deepEqual(incidentsIn(kit.files.get(INCIDENTS)), [{ v: SECRET_INCIDENTS_FORMAT, at: '2030-01-08T10:00:00.000Z', session: 'alpha', tool: 'Read', ...CALL_FIELDS, kind: ASSIGNED, fixture: true }]);
    assert.ok(!(kit.files.get(INCIDENTS) ?? '').includes(FAKE));
  });

  it("masks a search's marked value only its own test file's line holds, and files no task", async () => {
    const kit = new CliHarness(REVIEWED);
    assert.equal(maskedLine(await redact(kit, grepOf(`src/login.spec.ts:3:${assigned(FAKE)}`)), FAKE), fixtureNote);
    assert.equal(createdIn(kit.files.get(EVENTS_PATH)).length, 0);
  });

  const filed: readonly (readonly [string, Call, readonly string[]])[] = [
    ['a Bash result naming a spec path', { stdin: ran(`${SPEC}: ${assigned(FAKE)}`) }, [FAKE]],
    ['a Read of a test folder .env', readOf(join(APP, 'test', '.env'), assigned(FAKE)), [FAKE]],
    ['a marker only inside a longer word', readOf(SPEC, assigned(['attest', 'P4ssw0rd', 'Value9'].join(''))), []],
    ['a Read of a path that is no test', readOf(join(APP, 'src', 'login.ts'), assigned(FAKE)), [FAKE]],
    ['a value past 40 characters', readOf(SPEC, assigned(`${FAKE}${'x'.repeat(23)}`)), []],
    ['a value another shape also found', readOf(SPEC, `DB_PASSWORD=${FAKE}\n${assigned(FAKE)}`), [FAKE]],
    ['one qualifying and one other hit of the kind', readOf(SPEC, `${assigned(FAKE)}\n${assigned(REAL)}`), [FAKE, REAL]],
    ['a search line naming a spec path only after its own prefix', grepOf(`notes.md:3: see src/login.spec.ts: ${assigned(FAKE)}`), [FAKE]],
  ];
  for (const [what, call, values] of filed) {
    it(`still files the rotation task for ${what}`, async () => {
      const kit = new CliHarness(REVIEWED);
      const line = maskedLine(await redact(kit, call), ...values);
      assert.match(line, /bravo rotates it in T1\./);
      assert.equal(createdIn(kit.files.get(EVENTS_PATH)).length, 1);
      const lines = incidentsIn(kit.files.get(INCIDENTS));
      assert.equal(lines.filter((incident) => isRecord(incident) && incident['fixture'] === true).length, 0);
    });
  }

  it('files the rotation task for a marked value a spec file showed when secretGuard.fixtureSkip is off', async () => {
    const kit = new CliHarness({ ...REVIEWED, secretGuard: { fixtureSkip: false } });
    const line = maskedLine(await redact(kit, readOf(SPEC, assigned(FAKE))), FAKE);
    assert.equal(line, leakLine('bravo rotates it in T1.', ASSIGNED));
    assert.equal(createdIn(kit.files.get(EVENTS_PATH)).length, 1);
    assert.equal(incidentsIn(kit.files.get(INCIDENTS)).filter((incident) => isRecord(incident) && incident['fixture'] === true).length, 0);
  });

  it('files a new task for a real hit of the kind the same day after a fixture line', async () => {
    const kit = new CliHarness(REVIEWED);
    assert.equal(maskedLine(await redact(kit, readOf(SPEC, assigned(FAKE))), FAKE), fixtureNote);
    const real = maskedLine(await redact(kit, readOf(join(APP, 'src', 'login.ts'), assigned(REAL))), REAL);
    assert.equal(real, leakLine('bravo rotates it in T1.', ASSIGNED));
    assert.deepEqual(createdIn(kit.files.get(EVENTS_PATH)).map(([id]) => id), ['T1']);
    assert.deepEqual(
      incidentsIn(kit.files.get(INCIDENTS)).map((incident) => (isRecord(incident) ? [incident['fixture'], incident['task']] : [])),
      [
        [true, undefined],
        [undefined, 'T1'],
      ],
    );
  });
});

/** The shipped host adapters, Codex CLI's among them, loaded once as setup-hooks.test.ts loads them. */
const shipped = await loadShippedHosts(hostDeps().run);

describe('teamrig hook secret-redact: a host that takes no replaced answer (T5569)', () => {
  const LISTED = { ...REVIEWED, hosts: ['claude-code', 'codex-cli'] };

  /** The PostToolUse payload of a shell call in the project folder, as Codex CLI hands it on: its answer a plain text. */
  function ranOnCodex(output: string): string {
    return JSON.stringify({
      session_id: '0198c1d2-7a41-7c30-9f5e-3b6a2d4e8f10',
      cwd: APP,
      transcript_path: TRANSCRIPT,
      hook_event_name: 'PostToolUse',
      permission_mode: 'default',
      tool_name: 'Bash',
      tool_input: { command: 'run it' },
      tool_use_id: 'call_shell_1',
      tool_response: output,
    });
  }

  it('blocks a result holding a secret, so the host withholds it whole, files the rotation and names it', async () => {
    const kit = new CliHarness(LISTED);
    const result = await kit.run(['hook', 'secret-redact', '--host', 'codex-cli'], { stdin: ranOnCodex(`token ${TOKEN}\n`), shippedHosts: shipped, ...AS_ALPHA });
    assert.equal(result.code, EXIT.ok);
    assert.ok(!result.stdout.join('\n').includes(TOKEN), 'the reply holds the token');
    assert.deepEqual(JSON.parse(result.stdout[0] ?? ''), {
      decision: 'block',
      reason:
        'teamrig: this result held a secret (GitHub token); it was withheld whole before you saw it. Treat it as leaked: bravo rotates it in T1. Do not print it again. To see the rest of the result, run the step again so that its output leaves the secret out.',
    });
    assert.deepEqual(createdIn(kit.files.get(EVENTS_PATH)).map(([id, owner]) => [id, owner]), [['T1', 'bravo']]);
    assert.ok(!(kit.files.get(INCIDENTS) ?? '').includes(TOKEN), 'the incident log holds the token');
  });

  it('leaves a result with no secret alone', async () => {
    const kit = new CliHarness(LISTED);
    const result = await kit.run(['hook', 'secret-redact', '--host', 'codex-cli'], { stdin: ranOnCodex(' M src/app.ts\n'), shippedHosts: shipped, ...AS_ALPHA });
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, []]);
  });

  it("blocks it inside a hook after set too, beside the other members' lines", async () => {
    const kit = new CliHarness(LISTED);
    const result = await kit.run(['hook', 'after', 'secret-redact', 'loop-nudge', '--host', 'codex-cli'], { stdin: ranOnCodex(TOKEN), shippedHosts: shipped, ...AS_ALPHA });
    const reply: unknown = JSON.parse(result.stdout[0] ?? '');
    assert.ok(isRecord(reply));
    assert.equal(reply['decision'], 'block');
    assert.match(String(reply['reason']), /withheld whole before you saw it/u);
    assert.ok(!(result.stdout[0] ?? '').includes(TOKEN), 'the reply holds the token');
  });
});

describe("teamrig hook secret-redact: Antigravity CLI's text result (T6334)", () => {
  const LISTED = { ...REVIEWED, hosts: ['claude-code', 'antigravity-cli'] };
  const { postToolUseShellResult } = DOCS_BUILT_HOOK_INPUTS;
  const POST_TOOL_USE = ['--host', 'antigravity-cli', '--host-event', 'PostToolUse'];

  /** A run_command call's PostToolUse input from agy 1.5.22 in the project folder, `output` the command's output. */
  function ranOnAgy(output: string): string {
    return JSON.stringify({ ...postToolUseShellResult.input, cwd: APP, workspacePaths: [APP], result: `Command exited with code 0.\n\nCommand output:\n${output}` });
  }

  it("replaces the text the model reads with the redacted one, in agy's one reply field, and files the rotation", async () => {
    const kit = new CliHarness(LISTED);
    const result = await kit.run(['hook', 'after', 'secret-redact', 'loop-nudge', ...POST_TOOL_USE], { stdin: ranOnAgy(`token ${TOKEN}\n`), shippedHosts: shipped, ...AS_ALPHA });
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(JSON.parse(result.stdout[0] ?? ''), { overwriteResult: 'Command exited with code 0.\n\nCommand output:\ntoken [redacted GitHub token]\n' });
    assert.deepEqual(createdIn(kit.files.get(EVENTS_PATH)).map(([id, owner]) => [id, owner]), [['T1', 'bravo']]);
    assert.deepEqual(incidentsIn(kit.files.get(INCIDENTS)).map((line) => (isRecord(line) ? line['tool'] : undefined)), ['run_command']);
  });

  it('leaves a result with no secret, and an older agy that sends no result, alone', async () => {
    const kit = new CliHarness(LISTED);
    const clean = await kit.run(['hook', 'secret-redact', ...POST_TOOL_USE], { stdin: ranOnAgy(' M src/app.ts\n'), shippedHosts: shipped, ...AS_ALPHA });
    assert.deepEqual([clean.code, clean.stdout], [EXIT.ok, []]);
    const older = JSON.stringify({ ...postToolUseShellResult.input, result: undefined, cwd: APP, workspacePaths: [APP] });
    const unread = await kit.run(['hook', 'secret-redact', ...POST_TOOL_USE], { stdin: older, shippedHosts: shipped, ...AS_ALPHA });
    assert.deepEqual([unread.code, unread.stdout], [EXIT.ok, []]);
    assert.equal(kit.files.get(INCIDENTS), undefined);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { isRecord, recordField, type JsonRecord } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import { toJsonlLine } from '../core/jsonl.ts';
import type { HostSource } from '../composition/host-ports.ts';
import { ASK_REFUSED_NOTE } from '../hooks/permission.ts';
import { promptRefusedReason, rerunReason, UNNAMED_HOST } from '../hooks/prompt-refuse.ts';
import { routeHintOf, type HintRules } from '../permissions/route-hint.ts';
import { unsupported } from '../ports/host/index.ts';
import { APP, CLAUDE_SESSION, CliHarness, CONFIG_PATH, TEAM, TEAM_HOME, USER_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { FakeMergeGit } from '../testing/fake-merge-git.ts';
import { hostCalled, NO_SESSION_HOST, SHIPPED_HOST } from '../testing/host.ts';
import { COMMAND_TABLE } from './run.ts';
import { EXIT } from './runtime.ts';

const ASKS_OFF: JsonRecord = { ...TEAM, prompts: { hookAsks: 'refuse' } };
const ANSWERS_LOG = join(TEAM_HOME, 'state', 'prompt-answers.jsonl');
const REFUSED = (tool: string): JsonRecord => ({ behavior: 'deny', message: `Claude Code would ask a person to allow this ${tool} call. ${ASK_REFUSED_NOTE}` });
/** The shipped host's allow rules for one teamrig command, as its permissions adapter writes them. */
const SHIPPED_RULES: HintRules = { kind: 'synced', allowRulesFor: (command) => [`Bash(teamrig ${command} *)`, `PowerShell(teamrig ${command} *)`] };
/** The refusal of a teamrig `line` with the hint it takes on the shipped host. */
const HINTED = (tool: string, line: string): JsonRecord => ({ behavior: 'deny', message: promptRefusedReason('Claude Code', tool, routeHintOf(line, COMMAND_TABLE, SHIPPED_RULES)) });
const HOOK = ['hook', 'prompt-refuse'];
const NOTHING = { code: EXIT.ok, stdout: [], stderr: [] };

function request(tool: string, fields: JsonRecord = {}): string {
  return JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: CLAUDE_SESSION, cwd: APP, tool_name: tool, tool_input: { command: 'git fetch' }, ...fields });
}

function bashRequest(command: string): string {
  return request('Bash', { tool_input: { command } });
}

/** The prompt answers the hook logged, oldest first. */
async function answersOf(kit: CliHarness): Promise<unknown[]> {
  const text = (await kit.files.read(ANSWERS_LOG)) ?? '';
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line): unknown => JSON.parse(line));
}

/** The decision of a PermissionRequest answer the hook printed, or undefined. */
function permissionOf(result: CliResult): JsonRecord | undefined {
  const [line] = result.stdout;
  const parsed: unknown = line === undefined ? undefined : JSON.parse(line);
  const output = isRecord(parsed) ? recordField(parsed, 'hookSpecificOutput') : undefined;
  return output === undefined ? undefined : recordField(output, 'decision');
}

describe('hook prompt-refuse', () => {
  it('refuses a permission prompt when the team config turns asks off, saying what to do instead', async () => {
    const result = await new CliHarness(ASKS_OFF).run(HOOK, { stdin: request('Bash') });
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stderr, []);
    assert.deepEqual(permissionOf(result), REFUSED('Bash'));
  });

  it('names the host the prompt is in, and a host that does not say who it is as the AI CLI (T6014)', async () => {
    const codex = await new CliHarness(ASKS_OFF).run(HOOK, { stdin: bashRequest('rm -rf x'), host: hostCalled('Codex CLI', 'codex') });
    assert.deepEqual(permissionOf(codex), { behavior: 'deny', message: promptRefusedReason('Codex CLI', 'Bash') });
    assert.doesNotMatch(codex.stdout.join('\n'), /Claude Code/u);
    const unnamed = await new CliHarness(ASKS_OFF).run(HOOK, { stdin: bashRequest('rm -rf x'), host: NO_SESSION_HOST });
    assert.deepEqual(permissionOf(unnamed), { behavior: 'deny', message: `${UNNAMED_HOST} would ask a person to allow this Bash call. ${ASK_REFUSED_NOTE}` });
  });

  it('answers each prompt for its case: a read-only line runs, a line with a rerun form quotes it, anything else is refused', async () => {
    const kit = new CliHarness(ASKS_OFF);
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: bashRequest('cat f') })), { behavior: 'allow' });
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: bashRequest('cd /w && npm test') })), { behavior: 'deny', message: rerunReason('Claude Code', 'Bash', 'env -C /w npm test') });
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: bashRequest('rm -rf x') })), REFUSED('Bash'));
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: request('Write', { tool_input: { file_path: '/w/a', content: 'x' } }) })), REFUSED('Write'));
  });

  it("runs a sanctioned route's line, logging only its route, never its command", async () => {
    const kit = new CliHarness(ASKS_OFF);
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: bashRequest('teamrig merge --session alpha') })), { behavior: 'allow' });
    assert.deepEqual(await answersOf(kit), [
      { v: 1, at: '2030-01-08T10:00:00.000Z', session: null, claudeSession: CLAUDE_SESSION, tool: 'Bash', answer: 'route', route: 'merge', command: null },
    ]);
  });

  it('runs a push of the caller\'s own task branch to a remote of the repository, and refuses it for anyone else', async () => {
    const kit = new CliHarness(ASKS_OFF);
    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha']);
    const git: RunOptions['git'] = {
      branch: () => ({ ok: true, value: 'dev' }),
      head: () => undefined,
      pushTarget: () => ({ ok: true, value: undefined }),
      config: (_dir, key) => (key === 'remote.origin.url' ? { kind: 'set', value: 'u' } : { kind: 'unset' }),
    };
    const push = (command: string, env: Env, mergeGit?: FakeMergeGit): Promise<CliResult> => kit.run(HOOK, { stdin: bashRequest(command), env, git, ...(mergeGit === undefined ? {} : { mergeGit }) });
    assert.deepEqual(permissionOf(await push('git push -u origin feat/t1-x', { TEAMRIG_SESSION: 'alpha' })), { behavior: 'allow' });
    assert.deepEqual(permissionOf(await push('git push -u origin feat/t1-x', { TEAMRIG_SESSION: 'bravo' })), REFUSED('Bash'));
    assert.deepEqual(permissionOf(await push('git push -u origin feat/t1-x', {})), REFUSED('Bash'));
    assert.deepEqual(permissionOf(await push('git push -u upstream feat/t1-x', { TEAMRIG_SESSION: 'alpha' })), REFUSED('Bash'));
    // t1-x is off the default pattern: refused while origin lacks it, run once origin has it (#1433).
    assert.deepEqual(permissionOf(await push('git push -u origin t1-x', { TEAMRIG_SESSION: 'alpha' })), REFUSED('Bash'));
    const tracked = new FakeMergeGit();
    tracked.tracking.set('origin/t1-x', 'c1');
    assert.deepEqual(permissionOf(await push('git push -u origin t1-x', { TEAMRIG_SESSION: 'alpha' }, tracked)), { behavior: 'allow' });
  });

  it("refuses a route's line whose lookup fails, as a line it does not know", async () => {
    const kit = new CliHarness(ASKS_OFF);
    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha']);
    const git: RunOptions['git'] = {
      branch: () => ({ ok: true, value: 'dev' }),
      head: () => undefined,
      pushTarget: () => ({ ok: true, value: undefined }),
      config: () => {
        throw new Error('git is gone');
      },
    };
    const result = await kit.run(HOOK, { stdin: bashRequest('git push -u origin t1-x'), env: { TEAMRIG_SESSION: 'alpha' }, git });
    assert.deepEqual(permissionOf(result), REFUSED('Bash'));
  });

  it("refuses a route's line from another shell or through a program it does not place, a bash line naming the route's form", async () => {
    const kit = new CliHarness(ASKS_OFF);
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: request('PowerShell', { tool_input: { command: 'teamrig merge --session alpha' } }) })), REFUSED('PowerShell'));
    const relative = './teamrig merge --session alpha';
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: bashRequest(relative) })), HINTED('Bash', relative));
    assert.match(routeHintOf(relative, COMMAND_TABLE, SHIPPED_RULES) ?? '', /written `teamrig merge \[--session <id>\].*`, with the program word a bare `teamrig`/u);
  });

  it('runs no line whose output no hook sees, and names no form or hint that says it would run (T7670)', async () => {
    const kit = new CliHarness(ASKS_OFF);
    for (const command of ['git status', 'teamrig merge --session alpha', 'cd /w && npm test', 'teamrig list | sort']) {
      assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: request('Monitor', { tool_input: { command, description: 'watch' } }) })), REFUSED('Monitor'), command);
    }
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: bashRequest('git status') })), { behavior: 'allow' }, 'the same line on Bash');
  });

  it("names the allow rule a synced command takes, and only the plain-line hint on a host that keeps no permission rule (T6014)", async () => {
    const kit = new CliHarness(ASKS_OFF);
    const piped = 'teamrig list | sort';
    const answer = permissionOf(await kit.run(HOOK, { stdin: bashRequest(piped) }));
    assert.deepEqual(answer, HINTED('Bash', piped));
    assert.match(routeHintOf(piped, COMMAND_TABLE, SHIPPED_RULES) ?? '', /`teamrig automode install --yes`, which adds the host rule `Bash\(teamrig list \*\)`/u);
    const noRules: HostSource = (given) => ({ ...SHIPPED_HOST(given), permissions: unsupported('no permission rule is kept') });
    const plain = { behavior: 'deny', message: promptRefusedReason('Claude Code', 'Bash', routeHintOf(piped, COMMAND_TABLE, { kind: 'none' })) };
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: bashRequest(piped), host: noRules })), plain);
    assert.match(plain.message, /run it as one plain line of its own, piped into nothing but one read-only filter/u);
    assert.doesNotMatch(plain.message, /automode install/u);
  });

  it("gives a line of another shell the plain-line hint for a synced command, and no route's form (T6014)", async () => {
    const kit = new CliHarness(ASKS_OFF);
    const line = 'teamrig list --session alpha';
    const result = await kit.run(HOOK, { stdin: request('PowerShell', { tool_input: { command: line } }), host: hostCalled('Codex CLI', 'codex') });
    assert.deepEqual(permissionOf(result), { behavior: 'deny', message: promptRefusedReason('Codex CLI', 'PowerShell', routeHintOf(line, COMMAND_TABLE, { kind: 'none' })) });
    assert.match(result.stdout.join('\n'), /This host keeps no allow rule teamrig syncs, so run it as one plain line of its own, with no ask/u);
  });

  it('refuses on Windows a line whose halved text, the one bash receives there, runs a hidden command', async () => {
    const kit = new CliHarness(ASKS_OFF);
    const hidden = bashRequest(`ls a${'\\'.repeat(3)}; rm -f x`);
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: hidden, platform: 'win32' })), REFUSED('Bash'));
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: hidden, platform: 'linux' })), { behavior: 'allow' });
  });

  it('refuses a line that only reads but would print a secret', async () => {
    assert.deepEqual(permissionOf(await new CliHarness(ASKS_OFF).run(HOOK, { stdin: bashRequest('cat .env') })), REFUSED('Bash'));
  });

  it("refuses a line that only reads one of the host's own secret files, which the run's host names", async () => {
    const run: RunOptions = { stdin: bashRequest('cat ~/.claude/history.jsonl'), userHome: resolve(USER_HOME) };
    assert.deepEqual(permissionOf(await new CliHarness(ASKS_OFF).run(HOOK, run)), REFUSED('Bash'));
  });

  it("logs each answer with its sessions and the command's start", async () => {
    const kit = new CliHarness(ASKS_OFF);
    await kit.run(HOOK, { stdin: bashRequest('cat f'), env: { TEAMRIG_SESSION: 'alpha' } });
    await kit.run(HOOK, { stdin: bashRequest('rm -rf x') });
    assert.deepEqual(await answersOf(kit), [
      { v: 1, at: '2030-01-08T10:00:00.000Z', session: 'alpha', claudeSession: CLAUDE_SESSION, tool: 'Bash', answer: 'readonly', command: 'cat f' },
      { v: 1, at: '2030-01-08T10:00:00.000Z', session: null, claudeSession: CLAUDE_SESSION, tool: 'Bash', answer: 'refused', command: 'rm -rf x' },
    ]);
  });

  it("logs a command with a URL's user part redacted", async () => {
    const kit = new CliHarness(ASKS_OFF);
    await kit.run(HOOK, { stdin: bashRequest(['curl https://', 'token5678', '@api.example.com/x'].join('')) });
    assert.deepEqual(await answersOf(kit), [
      { v: 1, at: '2030-01-08T10:00:00.000Z', session: null, claudeSession: CLAUDE_SESSION, tool: 'Bash', answer: 'refused', command: 'curl https://[redacted]@api.example.com/x' },
    ]);
  });

  it('moves the answers over a week old to the archive at the next answer', async () => {
    const kit = new CliHarness(ASKS_OFF);
    const old = toJsonlLine({ v: 1, at: '2029-12-30T09:00:00.000Z', session: null, claudeSession: null, tool: 'Bash', answer: 'refused', command: 'rm -rf x' });
    await kit.files.write(ANSWERS_LOG, old);
    await kit.run(HOOK, { stdin: bashRequest('cat f') });
    assert.equal(kit.files.get(join(TEAM_HOME, 'state', 'archive', 'prompt-answers-20300108.jsonl')), old);
    assert.deepEqual(await answersOf(kit), [{ v: 1, at: '2030-01-08T10:00:00.000Z', session: null, claudeSession: CLAUDE_SESSION, tool: 'Bash', answer: 'readonly', command: 'cat f' }]);
  });

  it('still answers when the log cannot be written, and logs nothing when the prompt opens', async () => {
    const kit = new CliHarness(ASKS_OFF);
    const files = new FaultyFiles(kit.files).fail('append', ANSWERS_LOG, systemError('ENOSPC'));
    assert.deepEqual(permissionOf(await kit.run(HOOK, { stdin: bashRequest('cat f'), files })), { behavior: 'allow' });
    await kit.run(HOOK, { stdin: request('AskUserQuestion') });
    const on = new CliHarness({ ...TEAM, prompts: { hookAsks: 'ask' } });
    await on.run(HOOK, { stdin: bashRequest('rm -rf x') });
    assert.deepEqual([await answersOf(kit), await answersOf(on)], [[], []]);
  });

  it('lets the question picker and plan mode exit open, and another event go', async () => {
    const kit = new CliHarness(ASKS_OFF);
    for (const tool of ['AskUserQuestion', 'ExitPlanMode']) {
      assert.deepEqual(await kit.run(HOOK, { stdin: request(tool) }), NOTHING, tool);
    }
    assert.deepEqual(await kit.run(HOOK, { stdin: request('Bash', { hook_event_name: 'PreToolUse' }) }), NOTHING);
  });

  it('prints nothing with asks on, or with the config missing, broken or unreadable, and answers by default (T3356)', async () => {
    assert.deepEqual(await new CliHarness().run(HOOK, { stdin: request('Bash') }), await new CliHarness(ASKS_OFF).run(HOOK, { stdin: request('Bash') }));
    const on = [new CliHarness({ ...TEAM, prompts: { hookAsks: 'ask' } }), new CliHarness(null), new CliHarness('{ not json')];
    for (const kit of on) {
      assert.deepEqual(await kit.run(HOOK, { stdin: request('Bash') }), NOTHING);
    }
    const locked = new CliHarness(ASKS_OFF);
    const files = new FaultyFiles(locked.files).fail('read', CONFIG_PATH, systemError('EACCES'));
    assert.deepEqual(await locked.run(HOOK, { stdin: request('Bash'), files }), NOTHING);
  });

  it("prints nothing outside a team's projects or for input that is not a hook payload", async () => {
    assert.deepEqual(await new CliHarness(ASKS_OFF, null).run(HOOK, { stdin: request('Bash') }), NOTHING);
    assert.deepEqual(await new CliHarness(ASKS_OFF).run(HOOK, { stdin: 'not json' }), NOTHING);
  });
});

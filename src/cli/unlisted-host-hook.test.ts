import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { codexHooksFile } from '../adapters/hosts/codex-cli/hooks-file.ts';
import type { HookLauncher } from '../plugin-api/index.ts';
import { replyText } from '../testing/host.ts';
import { quietWorld } from '../testing/quiet-world.ts';
import { GUARD_HOOKS, GUARD_SET_HOOK } from './guard-runner.ts';
import { UnlistedHostError } from './host-choice.ts';
import { EXIT, type CliRuntime } from './runtime.ts';
import { answerUnlistedHost, unlistedHostNotice } from './unlisted-host-hook.ts';

interface HookRun {
  readonly runtime: Pick<CliRuntime, 'readStdin' | 'out' | 'env' | 'platform' | 'hostEvent'>;
  readonly error: UnlistedHostError;
  /** What the hook printed, a line per entry. */
  readonly stdout: readonly string[];
}

const SESSION = '0a1b2c3d-0000-4000-8000-0123456789ab';
const SESSION_START = JSON.stringify({ hook_event_name: 'SessionStart', session_id: SESSION, source: 'startup' });

/** A hook run in the quiet world for `codex-cli`, a host the team's `hosts` (claude-code) does not list. */
function unlistedRun(stdin: string = SESSION_START): HookRun {
  const world = quietWorld('dev', stdin);
  const stdout: string[] = [];
  const out = { stdout: (line: string): void => void stdout.push(line), stderr: (): void => undefined };
  const error = new UnlistedHostError('codex-cli', ['claude-code'], world.host);
  return { runtime: { readStdin: world.readStdin, out, env: {}, platform: world.platform }, error, stdout };
}

const HOOKS_TEXT = readFileSync(new URL('../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8');
const GUARD_ENTRY = 'dist/cli/guard-main.js';
const LAUNCHER: HookLauncher = {
  path: '/srv/a/.teamrig/bin/teamrig.mjs',
  entryFlag: '--launcher-entry',
  eventFlag: '--launcher-event',
  entries: new Map([
    ['dist/cli/main.js', 'main'],
    [GUARD_ENTRY, 'guard-main'],
  ]),
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** `hook <name>` from the words after a hook line's entry, as the CLI gets them. */
function hookCommand(words: readonly string[]): string {
  const at = words.indexOf('hook');
  assert.ok(at >= 0 && words[at + 1] !== undefined, words.join(' '));
  return `hook ${words[at + 1] ?? ''}`;
}

/** The `hook <name>` of every PreToolUse handler hooks.json runs through the guard entry. */
function pluginGuardLines(): readonly string[] {
  const source: unknown = JSON.parse(HOOKS_TEXT);
  const hooks = isRecord(source) && isRecord(source['hooks']) ? source['hooks'] : {};
  return listOf(hooks['PreToolUse'])
    .flatMap((group) => (isRecord(group) ? listOf(group['hooks']) : []))
    .flatMap((handler) => (isRecord(handler) ? [listOf(handler['args']).filter((word): word is string => typeof word === 'string')] : []))
    .filter((args) => args[0]?.endsWith(GUARD_ENTRY) === true)
    .map(hookCommand);
}

/** The `hook <name>` of every PreToolUse handler the Codex hooks file, rewritten from hooks.json, runs through the guard entry. */
function codexGuardLines(): readonly string[] {
  const result = codexHooksFile(JSON.parse(HOOKS_TEXT), { launcher: LAUNCHER });
  assert.equal(result.ok, true, result.ok ? '' : result.reason);
  const groups = result.ok ? (result.file.hooks.PreToolUse ?? []) : [];
  return groups
    .flatMap((group) => group.hooks)
    .map((handler) => handler.command.split(' '))
    .filter((words) => words[words.indexOf('--launcher-entry') + 1] === 'guard-main')
    .map(hookCommand);
}

describe('unlistedHostNotice', () => {
  it('names the listed hosts, the missing host and the line that turns the hooks back on', () => {
    const notice = unlistedHostNotice({ hostId: 'codex-cli', listed: ['claude-code', 'cursor'] });
    assert.match(notice, /this team's hosts \(claude-code, cursor\) does not list codex-cli/);
    assert.match(notice, /Add "codex-cli" to hosts in the team config, then start a new session\.$/);
  });
});

describe('answerUnlistedHost (T5735)', () => {
  it("greets the session once, in the host's own reply, with the notice for the person and the model", async () => {
    const run = unlistedRun();
    assert.equal(await answerUnlistedHost('hook session-start', run.error, run.runtime), EXIT.ok);
    const notice = unlistedHostNotice(run.error);
    assert.deepEqual(run.stdout, [replyText('session-start', { notice, context: notice })]);
  });

  it('writes nothing at the session start when the input is no session start', async () => {
    const run = unlistedRun('not json');
    assert.equal(await answerUnlistedHost('hook session-start', run.error, run.runtime), EXIT.ok);
    assert.deepEqual(run.stdout, []);
  });

  it('ends every other hook that is no guard cleanly with nothing written', async () => {
    for (const hook of ['hook stop', 'hook inbox-reminder', 'hook route-reminder']) {
      const run = unlistedRun();
      assert.equal(await answerUnlistedHost(hook, run.error, run.runtime), EXIT.ok, hook);
      assert.deepEqual(run.stdout, [], hook);
    }
  });

  it('leaves every guard to its refusal, so a call is never let through', async () => {
    assert.ok(GUARD_HOOKS.size > 0);
    for (const guard of GUARD_HOOKS) {
      const run = unlistedRun();
      assert.equal(await answerUnlistedHost(`hook ${guard}`, run.error, run.runtime), undefined, guard);
      assert.deepEqual(run.stdout, [], guard);
    }
  });

  it('leaves a guard set to its refusal, so no guard it runs lets a call through (T6028)', async () => {
    const run = unlistedRun();
    assert.equal(await answerUnlistedHost(`hook ${GUARD_SET_HOOK}`, run.error, run.runtime), undefined);
    assert.deepEqual(run.stdout, []);
  });

  // The answer keeps a guard's refusal by a name list kept apart from the hooks files; driving it from both files
  // catches the next guard a file runs that the list misses (T6030, after T6028's guard set).
  for (const [file, lines] of [
    ['hooks.json', pluginGuardLines()],
    ['the Codex hooks file', codexGuardLines()],
  ] as const) {
    it(`leaves every PreToolUse hook ${file} runs through the guard entry to its refusal (T6030)`, async () => {
      assert.ok(lines.length >= 6, String(lines.length));
      for (const line of lines) {
        const run = unlistedRun();
        assert.equal(await answerUnlistedHost(line, run.error, run.runtime), undefined, line);
        assert.deepEqual(run.stdout, [], line);
      }
    });
  }

  it('leaves a command that is no hook to its refusal', async () => {
    for (const command of ['config validate', 'hook']) {
      const run = unlistedRun();
      assert.equal(await answerUnlistedHost(command, run.error, run.runtime), undefined, command);
    }
  });
});

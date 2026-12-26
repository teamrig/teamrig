import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isRecord, stringField } from '../core/guards.ts';
import { HOOK_UNFINISHED_AFTER_MS } from '../hooks/hook-carry.ts';
import { APP, CLAUDE_SESSION, CLI_PID, CliHarness, KIT, TEAM, TEAM_HOME, USER_HOME } from '../testing/cli-harness.ts';
import { FaultyFiles } from '../testing/faulty-files.ts';
import { hookTimeFindings } from './hook-slow-check.ts';
import { EXIT } from './runtime.ts';
import { SLOW_HOOK_MARK_MS, slowHookLogs, watchSlowHook } from './slow-hook.ts';

const STATE = join(TEAM_HOME, 'state');
const VERIFY_LINE = 'VERIFY T1 was to be verified by 01-08 (proof: the nightly run): done with the proof, or back to in-progress';
const DIGEST = 'register changes in your tree since your last prompt';

function payload(event: 'Stop' | 'UserPromptSubmit'): string {
  return JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, hook_event_name: event, ...(event === 'Stop' ? { stop_hook_active: false } : { prompt: 'go on' }) });
}

/** Runs a hook until it reads `path`, where it stays, as one its AI CLI cut there. */
async function cutAtRead(kit: CliHarness, hook: 'stop' | 'inbox-reminder', session: string, path: string): Promise<void> {
  const files = new FaultyFiles(kit.files);
  const reached = files.stall('read', path);
  const ended = kit.run(['hook', hook], { stdin: payload(hook === 'stop' ? 'Stop' : 'UserPromptSubmit'), env: { TEAMRIG_SESSION: session }, files });
  await Promise.race([reached, ended.then(() => assert.fail(`the ${hook} hook ended without reading ${path}`))]);
}

/** All the prompt hook gave, for the model and for the human. */
async function promptText(kit: CliHarness, session: string): Promise<string> {
  const result = await kit.run(['hook', 'inbox-reminder'], { stdin: payload('UserPromptSubmit'), env: { TEAMRIG_SESSION: session } });
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  const text = result.stdout.join('\n');
  if (!text.startsWith('{')) {
    return text;
  }
  const parsed: unknown = JSON.parse(text);
  assert.ok(isRecord(parsed));
  const output = parsed['hookSpecificOutput'];
  return [isRecord(output) ? stringField(output, 'additionalContext') : undefined, stringField(parsed, 'systemMessage')].filter((part) => part !== undefined).join('\n');
}

/** Alpha's T1 is to be verified today, which a stop says once a day. */
async function dueToday(): Promise<CliHarness> {
  const kit = new CliHarness();
  for (const argv of [
    ['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha'],
    ['set', 'T1', '--status', 'in-progress', '--session', 'alpha'],
    ['set', 'T1', '--status', 'verifying', '--waits', 'time:2030-02-01 09:00', '--note', 'shipped', '--followups', 'none', '--proof', 'the nightly run', '--due', '2030-01-08', '--session', 'alpha'],
  ]) {
    const result = await kit.run(argv);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
  }
  return kit;
}

/** The record the entry script of a stop hook leaves once it is slow, with no end as nothing let it write one. */
async function recordCutStop(kit: CliHarness): Promise<void> {
  const lines: string[] = [];
  watchSlowHook(
    ['hook', 'stop'],
    {
      process: { on: () => undefined, pid: CLI_PID, env: { TEAMRIG_HOME: KIT } },
      clock: { timeOrigin: kit.clock.now(), now: () => SLOW_HOOK_MARK_MS },
      setTimeout: (fire) => {
        fire();
        return { unref: () => undefined };
      },
      homedir: () => USER_HOME,
    },
    { append: (_path, text) => void lines.push(text), makeFolder: () => undefined, size: () => 0, rename: () => undefined },
  );
  await kit.files.write(slowHookLogs(KIT).live, lines.join(''));
}

describe('a hook cut after a step marked its text as given (T8047)', () => {
  it('a stop cut in a later step is named by the hook time record, and its line comes with the next prompt, once', async () => {
    const kit = await dueToday();
    await recordCutStop(kit);
    await cutAtRead(kit, 'stop', 'alpha', join(STATE, 'hookless.json'));
    kit.clock.advance(HOOK_UNFINISHED_AFTER_MS);
    const [finding, ...others] = await hookTimeFindings(kit.files, KIT, kit.clock.now());
    assert.deepEqual([finding?.kind, others], ['hook-cut', []]);
    assert.match(finding?.detail ?? '', /: stop 1;/);
    assert.equal((await promptText(kit, 'alpha')).split(VERIFY_LINE).length, 2, 'the line, once');
    assert.ok(!(await promptText(kit, 'alpha')).includes(VERIFY_LINE));
  });

  it("a prompt cut while it reads the inbox leaves the leader's digest, whose cursor has moved, to the next one, once", async () => {
    const kit = new CliHarness({ ...TEAM, register: { leaderDigest: true } });
    await promptText(kit, 'lead');
    kit.clock.advance(1_000);
    await kit.run(['add', '--title', 'Ship the signup page', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
    await cutAtRead(kit, 'inbox-reminder', 'lead', join(STATE, 'inbox', 'lead.md'));
    assert.equal((await promptText(kit, 'lead')).split(DIGEST).length, 2, 'the digest, once');
    assert.ok(!(await promptText(kit, 'lead')).includes(DIGEST));
  });
});

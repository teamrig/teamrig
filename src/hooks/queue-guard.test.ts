import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import type { HookReply } from '../ports/host/index.ts';
import { testConfig } from '../testing/config.ts';
import { hookEventOf, replyText, shellCallOf } from '../testing/host.ts';
import { queueGuardReply, unqueuedOf, type QueueGuardEnv } from './queue-guard.ts';

const APP = resolve('/', 'work', 'app');

function env(overrides: Partial<QueueGuardEnv> = {}): QueueGuardEnv {
  return { cwd: APP, home: resolve('/', 'u'), unqueued: 'deny', session: async () => 'alpha', ...overrides };
}

function payload(command: string, toolName = 'Bash'): JsonRecord {
  return { tool_name: toolName, tool_input: { command } };
}

/** The guard's reply to the event the shipped host reads out of this hook input. */
function replyTo(input: JsonRecord, overrides: Partial<QueueGuardEnv> = {}): Promise<HookReply | undefined> {
  return queueGuardReply(hookEventOf(input), env(overrides));
}

/** The reason of a refusal; fails the spec when the reply is none or no refusal. */
function denialOf(reply: HookReply | undefined, what: string): string {
  const verdict = reply?.verdict;
  assert.ok(verdict?.kind === 'deny', what);
  return verdict.reason;
}

async function reasonOf(command: string, overrides: Partial<QueueGuardEnv> = {}, toolName = 'Bash'): Promise<string> {
  return denialOf(await replyTo(payload(command, toolName), overrides), command);
}

describe('queueGuardReply', () => {
  it('refuses a test run outside the host lock and hands back the teamrig queue and teamrig test call', async () => {
    const reason = await reasonOf('npm test');
    assert.ok(reason.startsWith('teamrig queue guard: this line runs a test or a build outside the host lock'), reason);
    assert.ok(reason.includes("`teamrig queue --session alpha --what 'npm test' -- teamrig test --session alpha -- npm test`"), reason);
    assert.ok(reason.endsWith('[delivery.queue.unqueued]'), reason);
  });

  it('hands back a build as a teamrig queue call alone', async () => {
    assert.ok((await reasonOf('npm run build')).includes("`teamrig queue --session alpha --what 'npm run build' -- npm run build`"));
    assert.ok((await reasonOf('tsc --noEmit')).includes("`teamrig queue --session alpha --what 'tsc --noEmit' -- tsc --noEmit`"));
  });

  it('names every step of the line, in order', async () => {
    const reason = await reasonOf('npm run build && npx vitest run');
    assert.ok(
      reason.includes(
        "`teamrig queue --session alpha --what 'npm run build' -- npm run build`, then " +
          "`teamrig queue --session alpha --what 'npx vitest run' -- teamrig test --session alpha -- npx vitest run`",
      ),
      reason,
    );
  });

  it('hands back what a package runner starts as the runner line itself, its options kept, one step per runner', async () => {
    assert.ok((await reasonOf('npx -p typescript tsc --noEmit')).includes('-- npx -p typescript tsc --noEmit`'));
    assert.ok((await reasonOf('pnpm exec vitest run')).includes('-- teamrig test --session alpha -- pnpm exec vitest run`'));
    const both = await reasonOf('npx bash -c "tsc && vitest run"');
    assert.ok(both.includes("-- teamrig test --session alpha -- npx bash -c 'tsc && vitest run'`"), both);
    assert.ok(!both.includes(', then '), both);
  });

  it('quotes a word the shell would split, keeps one only known when it runs, and cuts a long label', async () => {
    assert.ok((await reasonOf('npm test -- --grep "a b"')).includes("-- npm test -- --grep 'a b'`"));
    assert.ok((await reasonOf('npx vitest run $FILE')).includes('-- npx vitest run "$FILE"`'));
    const long = await reasonOf('node --test src/one/very/long/path/to/a.test.ts');
    assert.ok(long.includes("--what 'node --test src/one/very/long/path/to...' --"), long);
  });

  it('says where a step runs when the line moves away from its folder', async () => {
    assert.ok((await reasonOf('cd sub && tsc')).includes(`-- tsc\` (from ${join(APP, 'sub')})`));
    assert.ok(!(await reasonOf('tsc')).includes('(from '));
  });

  it('names the <you> placeholder when the tab is bound to no session', async () => {
    assert.ok((await reasonOf('npm test', { session: async () => undefined })).includes('--session <you> --what'));
  });

  it('says to run the call in the Bash tool for a PowerShell line', async () => {
    assert.ok((await reasonOf('npm test', {}, 'PowerShell')).includes('run it in the Bash tool'));
    assert.ok(!(await reasonOf('npm test')).includes('Bash tool'));
  });

  it('stays quiet for a step teamrig queue or teamrig test starts, and for a line that only quotes one', async () => {
    for (const command of [
      "teamrig queue --session a --what 'tests' -- teamrig test --session a -- npm test",
      "teamrig queue --session a --what 'build' -- npm run build",
      'teamrig test --session a -- node --test src/a.test.ts',
      'teamrig queue --session a --what x -- "npm run lint && npm test"',
      'env -C /work/app /c/kit/bin/teamrig queue --session a --what x -- /c/kit/bin/teamrig test --session a -- "npx tsc -p tsconfig.json && node --test src/a.test.ts"',
      'git commit -m "npm test"',
      "cat > notes.md <<'EOF'\nnpm test\nEOF",
      'npm install',
      'git status',
      'tsc --version',
      'npx vitest --help',
      'npx eslint src',
    ]) {
      assert.equal(await replyTo(payload(command)), undefined, command);
    }
  });

  it('reads the session only when it refuses', async () => {
    let reads = 0;
    const counted = env({
      session: async () => {
        reads += 1;
        return 'alpha';
      },
    });
    await queueGuardReply(hookEventOf(payload('git status')), counted);
    assert.equal(reads, 0);
    await queueGuardReply(hookEventOf(payload('npm test')), counted);
    assert.equal(reads, 1);
  });

  it('stays quiet when the team allows unqueued steps, for a call with no command and for a call that is no shell line', async () => {
    assert.equal(await replyTo(payload('npm test'), { unqueued: 'allow' }), undefined);
    for (const input of [{ tool_name: 'Bash' }, { tool_name: 'Bash', tool_input: { command: 1 } }, { tool_name: 'Read', tool_input: { file_path: 'npm test' } }]) {
      assert.equal(await replyTo(input), undefined, JSON.stringify(input));
    }
  });

  it('refuses a call when any text its shell may run holds a step, naming the calls of the first such text', async () => {
    const event = hookEventOf(payload('git status'));
    const call = { ...shellCallOf('Bash', 'git status'), readings: ['git status', 'npm run build', 'npm test'] };
    const reason = denialOf(await queueGuardReply({ ...event, call }, env()), 'a rewritten text');
    assert.ok(reason.includes("-- npm run build`"), reason);
    assert.ok(!reason.includes('npm test'), reason);
  });

  it('hands the shipped host a PreToolUse refusal', async () => {
    const parsed: unknown = JSON.parse(replyText('tool-start', await replyTo(payload('npm test'))));
    const hook = isRecord(parsed) ? parsed['hookSpecificOutput'] : undefined;
    assert.ok(isRecord(hook));
    assert.equal(stringField(hook, 'hookEventName'), 'PreToolUse');
    assert.equal(stringField(hook, 'permissionDecision'), 'deny');
  });

  it("judges from the payload's folder when it names one", async () => {
    const other = resolve('/', 'work', 'other');
    const reason = denialOf(await replyTo({ tool_name: 'Bash', tool_input: { command: 'tsc' }, cwd: other }), 'tsc');
    assert.ok(!reason.includes('(from '), reason);
  });
});

describe('unqueuedOf', () => {
  it("takes a loaded config's choice, and the default allow for a missing or broken one so a broken config refuses no test", () => {
    const config = testConfig({ delivery: { queue: { unqueued: 'deny' } } });
    assert.equal(unqueuedOf({ status: 'loaded', path: 'c.json', config, issues: [], warnings: [] }), 'deny');
    for (const load of [undefined, { status: 'missing', path: 'c.json' } as const, { status: 'unreadable', path: 'c.json', issue: { path: '', message: 'bad' } } as const]) {
      assert.equal(unqueuedOf(load), 'allow');
    }
  });
});

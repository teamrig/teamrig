import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { antigravityHooksFile } from '../adapters/hosts/antigravity-cli/hooks-file.ts';
import { codexHooksFile } from '../adapters/hosts/codex-cli/hooks-file.ts';
import { buildRouting } from '../adapters/hosts/opencode/routing.ts';
import type { HookLauncher } from '../plugin-api/index.ts';
import { GUARD_LIMIT_MS, guardLimitMs } from './guard-runner.ts';

/** Node.js, and on some hosts the kit launcher, starting before the runner's own limit counts: long, as a loaded host needs many seconds for it. */
const START_MARGIN_MS = 20_000;
/** The margin a line an earlier setup wrote must still have: its timeout leaves room for no more. */
const EARLIER_START_MARGIN_MS = 2_000;
/** The timeout, in seconds, that hooks files written before T7817 give a guard line, which names no limit. */
const EARLIER_TIMEOUT_SECONDS = 15;

const LAUNCHER: HookLauncher = {
  path: '/srv/a/.teamrig/bin/teamrig.mjs',
  entryFlag: '--launcher-entry',
  eventFlag: '--launcher-event',
  entries: new Map([
    ['dist/cli/main.js', 'main'],
    ['dist/cli/guard-main.js', 'guard-main'],
  ]),
};

/** One guard line as a host runs it: its words, and the timeout that host gives it. */
interface HostGuardLine {
  readonly words: readonly string[];
  readonly timeoutMs: number;
}

const SHIPPED: unknown = JSON.parse(readFileSync(new URL('../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8'));
/** hooks.json as it was before T7817, cut to one guard line: no limit of its own, under the old timeout. */
const EARLIER: unknown = {
  hooks: {
    PreToolUse: [
      {
        matcher: 'Bash|PowerShell',
        hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/cli/guard-main.js', 'hook', 'guards', 'push-guard', '--host', 'claude-code'], timeout: EARLIER_TIMEOUT_SECONDS }],
      },
    ],
  },
};

/** The guard lines among `handlers`, whose command is one line run through the kit launcher. */
function launcherGuards(handlers: readonly { readonly command: string; readonly timeout: number }[]): readonly HostGuardLine[] {
  return handlers
    .filter(({ command }) => command.includes('--launcher-entry guard-main '))
    .map(({ command, timeout }) => ({ words: command.split(' '), timeoutMs: timeout * 1_000 }));
}

function codexGuards(source: unknown): readonly HostGuardLine[] {
  const result = codexHooksFile(source, { launcher: LAUNCHER });
  assert.equal(result.ok, true, result.ok ? '' : result.reason);
  return result.ok ? launcherGuards((result.file.hooks.PreToolUse ?? []).flatMap((group) => group.hooks)) : [];
}

function antigravityGuards(source: unknown): readonly HostGuardLine[] {
  const result = antigravityHooksFile(source, { launcher: LAUNCHER, shell: 'sh' });
  assert.equal(result.ok, true, result.ok ? '' : result.reason);
  return result.ok ? launcherGuards((result.file['teamrig']?.PreToolUse ?? []).flatMap((group) => group.hooks)) : [];
}

function opencodeGuards(source: unknown): readonly HostGuardLine[] {
  const route = buildRouting(source, '/opt/teamrig')?.preTool;
  assert.ok(route);
  return [...route.matchers.flatMap(({ commands }) => commands), ...route.always]
    .filter(({ entry }) => entry === 'dist/cli/guard-main.js')
    .map(({ args, timeoutMs }) => ({ words: args, timeoutMs }));
}

// Claude Code runs hooks.json itself: guard-hooks.test.ts holds its lines.
const HOSTS: readonly (readonly [string, (source: unknown) => readonly HostGuardLine[]])[] = [
  ['codex-cli', codexGuards],
  ['antigravity-cli', antigravityGuards],
  ['opencode', opencodeGuards],
];

describe("a guard's answer limit on each host that gets its hook lines from hooks.json (T7817)", () => {
  for (const [host, guardsOf] of HOSTS) {
    it(`gives ${host}'s guard lines 90 s to answer, under a timeout past it, so a guard that hangs still blocks the call`, () => {
      const lines = guardsOf(SHIPPED);
      assert.ok(lines.length > 0);
      for (const { words, timeoutMs } of lines) {
        assert.equal(guardLimitMs(words), 90_000, words.join(' '));
        assert.ok(timeoutMs >= guardLimitMs(words) + START_MARGIN_MS, `${words.join(' ')}: timeout ${timeoutMs} ms`);
      }
    });

    it(`keeps the guard line an earlier setup wrote for ${host} at the limit its old timeout holds`, () => {
      const lines = guardsOf(EARLIER);
      assert.equal(lines.length, 1);
      for (const { words, timeoutMs } of lines) {
        assert.equal(guardLimitMs(words), GUARD_LIMIT_MS);
        assert.ok(timeoutMs >= GUARD_LIMIT_MS + EARLIER_START_MARGIN_MS, `timeout ${timeoutMs} ms`);
      }
    });
  }
});

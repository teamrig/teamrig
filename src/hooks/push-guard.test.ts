import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_COMMITS } from '../config/defaults.ts';
import type { CommitGate, PushToProtected, SkipHooks } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import type { CommitRange, CommitStat } from '../push-guard/commit-size.ts';
import { GIT_CLI } from '../push-guard/git.ts';
import type { HelperEntry } from '../push-guard/helper-chain.ts';
import type { ConfigValue } from '../push-guard/invocations.ts';
import type { GitRead } from '../core/git-run.ts';
import { leasedReason, type RepoState } from '../push-guard/push.ts';
import { ASK_REFUSED_NOTE } from './permission.ts';
import { testConfig } from '../testing/config.ts';
import { hookEventOf, replyText } from '../testing/host.ts';
import {
  allowedPushNote,
  clearedPushNote,
  commitsOf,
  credentialExposureReason,
  helperChainDoubt,
  helperChainReason,
  UNKNOWN_FOLDER_DOUBT,
  protectedBranchesOf,
  pushGuardReply,
  pushToProtectedOf,
  skipHooksHold,
  skipHooksOf,
  skipHooksReason,
  unclearedPushReason,
  type PushClearance,
  type PushGuardEnv,
} from './push-guard.ts';

function fakeRepo(branch: string) {
  return {
    branch: mock.fn((_dir: string): GitRead<string | undefined> => ({ ok: true, value: branch })),
    head: mock.fn((_dir: string): string | undefined => undefined),
    pushTarget: mock.fn((_dir: string, _branch?: string): GitRead<string | undefined> => ({ ok: true, value: undefined })),
    config: mock.fn((_dir: string, _key: string): ConfigValue => ({ kind: 'unset' })),
  } satisfies RepoState;
}

function env(branch = 'feature') {
  return {
    cwd: '/fallback',
    home: '/u',
    cdPath: undefined,
    repo: fakeRepo(branch),
    protectedBranches: ['main'],
    pushToProtected: 'ask',
    commits: DEFAULT_COMMITS,
    commitLog: { between: () => ({ kind: 'listed', commits: [] }) },
    helpers: { entries: mock.fn((_dir: string): GitRead<readonly HelperEntry[]> => ({ ok: true, value: [] })) },
    skipHooks: 'deny',
    clearance: async () => assert.fail('read the clearance outside pushToProtected: lead'),
  } satisfies PushGuardEnv;
}

/**
 * The hook's stdout for `input`, a hook input as the host sends it on `platform`: the guard's reply as the shipped
 * host words it, '' when the guard has none.
 */
async function pushGuardOutput(input: JsonRecord, guardEnv: PushGuardEnv, platform: NodeJS.Platform = 'linux'): Promise<string> {
  return replyText('tool-start', await pushGuardReply(hookEventOf(input, platform), guardEnv));
}

const CHOICES: readonly PushToProtected[] = ['ask', 'allow', 'lead', 'gated'];

const payload = (command: string, extra: Record<string, unknown> = {}) => ({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command }, ...extra });

function decisionOf(output: string): unknown {
  const parsed: unknown = JSON.parse(output);
  assert.ok(isRecord(parsed) && isRecord(parsed['hookSpecificOutput']));
  assert.equal(parsed['hookSpecificOutput']['hookEventName'], 'PreToolUse');
  assert.match(String(parsed['hookSpecificOutput']['permissionDecisionReason']), /protected branch \(main\)/);
  return parsed['hookSpecificOutput']['permissionDecision'];
}

function hookOutput(output: string): { decision: unknown; reason: string } {
  const parsed: unknown = JSON.parse(output);
  assert.ok(isRecord(parsed) && isRecord(parsed['hookSpecificOutput']));
  return { decision: parsed['hookSpecificOutput']['permissionDecision'], reason: String(parsed['hookSpecificOutput']['permissionDecisionReason']) };
}

/** The note an allowed push gets: a `systemMessage` and no permission decision, so the normal permission flow decides. */
function noteOf(output: string): string {
  const parsed: unknown = JSON.parse(output);
  assert.ok(isRecord(parsed));
  assert.deepEqual(Object.keys(parsed), ['systemMessage']);
  return String(parsed['systemMessage']);
}

describe('pushGuardOutput', () => {
  it('refuses a push to a protected branch with the route instead of asking, and a force-push with its own reason (T3356)', async () => {
    const refused = hookOutput(await pushGuardOutput(payload('git push origin main'), env()));
    assert.equal(refused.decision, 'deny');
    assert.equal(
      refused.reason,
      'This push updates a protected branch (main) while other sessions may be working. Push your own branch and rebase it onto the current one instead. ' +
        ASK_REFUSED_NOTE,
    );
    assert.doesNotMatch(refused.reason, /Confirm|To stop asking/);
    const denied = await pushGuardOutput(payload('git push -f origin main'), env());
    assert.equal(decisionOf(denied), 'deny');
    assert.doesNotMatch(denied, /pushToProtected/);
  });

  it("reads a push a package runner or a version manager starts as the line's own (T3069)", async () => {
    for (const line of ['npx -c "git push origin main"', 'npx bash -c "git push origin main"', 'pnpm exec sh -c "git push origin main"', 'volta run git push origin main', 'uv run git push origin main']) {
      assert.equal(decisionOf(await pushGuardOutput(payload(line), env())), 'deny', line);
    }
    assert.equal(decisionOf(await pushGuardOutput(payload('npx -c "git push -f origin main"'), env())), 'deny');
    assert.equal(await pushGuardOutput(payload('npx -c "git push origin feature"'), env()), '');
    assert.equal(await pushGuardOutput(payload('uv run git push origin feature'), env()), '');
  });

  it("asks about a push in a package runner's shell line whatever shell the line or an .npmrc picks for it", async () => {
    for (const line of [`npx --script-shell=bash -c "git p''ush origin main"`, `npm_config_script_shell=bash npx -c "git p''ush origin main"`, 'npx -c "git p^ush origin main"', 'npx --script-shell=node -c "x"']) {
      assert.equal(decisionOf(await pushGuardOutput(payload(line), env())), 'deny', line);
    }
  });

  it('emits nothing for a branch push, a heredoc note or a payload without a command', async () => {
    assert.equal(await pushGuardOutput(payload('git push origin feature'), env()), '');
    assert.equal(await pushGuardOutput(payload("cat > n.md <<'EOF'\ngit push origin main\nEOF"), env()), '');
    assert.equal(await pushGuardOutput({ tool_name: 'Read', tool_input: { file_path: 'x' } }, env()), '');
    assert.equal(await pushGuardOutput({ tool_name: 'Bash', tool_input: {} }, env()), '');
  });

  it('reads PowerShell commands with the PowerShell escape rules', async () => {
    const command = "git commit -m @'\ngit push origin main\n'@";
    assert.equal(await pushGuardOutput(payload(command, { tool_name: 'PowerShell' }), env()), '');
    assert.equal(decisionOf(await pushGuardOutput(payload('git push origin main; Write-Host ok', { tool_name: 'PowerShell' }), env())), 'deny');
  });

  it("resolves a bare push in the payload's folder, else the hook's own", async () => {
    const withCwd = env('main');
    await pushGuardOutput(payload('git push'), withCwd);
    assert.equal(withCwd.repo.branch.mock.calls[0]?.arguments[0], resolve('/work/app'));

    const without = env('main');
    await pushGuardOutput({ tool_name: 'Bash', tool_input: { command: 'git -C sub push' } }, without);
    assert.equal(without.repo.branch.mock.calls[0]?.arguments[0], resolve('/fallback', 'sub'));
  });

  it('reads a relative cd by the search path of its environment', async () => {
    const push = 'cd sub && git push origin HEAD';
    assert.equal(decisionOf(await pushGuardOutput(payload(push), { ...env(), cdPath: '/srv' })), 'deny');
    assert.equal(await pushGuardOutput(payload('cd ./sub && git push origin HEAD'), { ...env(), cdPath: '/srv' }), '');
    assert.equal(await pushGuardOutput(payload(push), { ...env(), cdPath: '.:' }), '');
    assert.equal(await pushGuardOutput(payload(push), env()), '');
  });

  it('refuses a push it cannot read with confidence, saying what it cannot read and the route (T3356)', async () => {
    for (const command of ['git -C "$REPO" push', 'cd "$REPO" && git push', "bash -c 'git push origin feature", 'git push $ARGS']) {
      const output = await pushGuardOutput(payload(command), env());
      assert.equal(decisionOf(output), 'deny', command);
      // A push from a folder only known when it runs also earns the doubt about that folder's credential helpers (T5110).
      assert.match(output, /The guard cannot tell whether this command pushes to a protected branch \(main\): .+\. Write the push out plainly, a branch named and no command built at run time\. (teamrig push guard: a git command here reaches a remote from a folder only known when the line runs, .+ )?teamrig guards never ask a person/, command);
      assert.doesNotMatch(output, /pushToProtected/, command);
    }
  });

  it('emits nothing when no branch is protected, even for a mirror, a force-push or a line it cannot read', async () => {
    for (const command of ['git push --mirror origin', 'git push -f origin main', 'git push origin main']) {
      assert.equal(await pushGuardOutput(payload(command), { ...env(), protectedBranches: [] }), '', command);
    }
    // A word read only when it runs may still be --no-verify: the commit guard asks about it on any branch.
    assert.equal(await pushGuardOutput(payload('git push $ARGS'), { ...env(), protectedBranches: [], skipHooks: 'allow' }), '');
    const unread = hookOutput(await pushGuardOutput(payload('git push $ARGS'), { ...env(), protectedBranches: [] }));
    assert.equal(unread.decision, 'deny');
    assert.match(unread.reason, /^teamrig commit guard: a word only known when it runs may turn the repository's hooks off: git push \(/);
  });

  it('runs a PowerShell call operator and a cmd /c line through the same rules', async () => {
    assert.equal(decisionOf(await pushGuardOutput(payload("& 'C:\\Program Files\\Git\\cmd\\git.exe' push origin main", { tool_name: 'PowerShell' }), env())), 'deny');
    assert.equal(decisionOf(await pushGuardOutput(payload('cmd /c "git push -f origin main"', { tool_name: 'PowerShell' }), env())), 'deny');
  });
});

describe('pushGuardOutput: pushToProtected', () => {
  const allow = (): PushGuardEnv => ({ ...env(), pushToProtected: 'allow' });

  it('allow: lets a normal push to a protected branch through with a one-line note', async () => {
    for (const command of ['git push origin main', 'git push origin HEAD:main', 'git push --all origin', 'git push origin :']) {
      assert.equal(noteOf(await pushGuardOutput(payload(command), allow())), 'teamrig did not ask about this push to a protected branch (main): pushGuard.pushToProtected is allow.', command);
    }
    assert.equal(allowedPushNote(['main', 'master']), 'teamrig did not ask about this push to a protected branch (main, master): pushGuard.pushToProtected is allow.');
    assert.equal(await pushGuardOutput(payload('git push origin feature'), allow()), '');
  });

  it('allow: still refuses a force-push, mirror or delete, without naming the switch', async () => {
    for (const command of ['git push -f origin main', 'git push --mirror origin', 'git push origin --delete main', 'git push origin :main']) {
      const output = await pushGuardOutput(payload(command), allow());
      assert.equal(decisionOf(output), 'deny', command);
      assert.doesNotMatch(output, /pushToProtected/, command);
    }
  });

  it('allow: still asks about a line it cannot read, without naming the switch', async () => {
    for (const command of ['git push $ARGS', 'git push origin main; git push $ARGS']) {
      const { decision, reason } = hookOutput(await pushGuardOutput(payload(command), allow()));
      assert.equal(decision, 'deny', command);
      assert.match(reason, /^The guard cannot tell whether this command pushes to a protected branch \(main\)/, command);
      assert.doesNotMatch(reason, /pushToProtected/, command);
    }
  });

  it('refuses a --force-with-lease push under either choice with the route, without naming the switch (T3356)', async () => {
    for (const choice of CHOICES) {
      const { decision, reason } = hookOutput(await pushGuardOutput(payload('git push --force-with-lease origin main'), { ...env(), pushToProtected: choice }));
      assert.deepEqual([decision, reason], ['deny', `${leasedReason(['main'])} ${ASK_REFUSED_NOTE}`], choice);
    }
  });
});

describe('pushGuardOutput: pushToProtected lead (T684)', () => {
  const lead = (clearance: PushClearance) => ({ ...env(), pushToProtected: 'lead', clearance: mock.fn(async (): Promise<PushClearance> => clearance) }) satisfies PushGuardEnv;
  const NONE: Extract<PushClearance, { readonly kind: 'none' }> = { kind: 'none', approver: 'boss', why: "boss has approved no waiting task of alpha's" };

  it("lets the lead's own normal push through with a note", async () => {
    const guarded = lead({ kind: 'lead', lead: 'boss' });
    const note = noteOf(await pushGuardOutput(payload('git push origin main'), guarded));
    assert.equal(note, 'teamrig let this push to a protected branch (main) through: the lead (boss) pushes unasked [pushGuard.pushToProtected: lead].');
    assert.equal(guarded.clearance.mock.callCount(), 1);
  });

  it("lets another session's push through once the lead approved its waiting task, naming the task", async () => {
    const note = noteOf(await pushGuardOutput(payload('git push origin HEAD:main'), lead({ kind: 'approved', by: 'boss', task: 'T7' })));
    assert.equal(
      note,
      'teamrig let this push to a protected branch (main) through: boss approved T7; set its next status once pushed, as the approval covers this push only [pushGuard.pushToProtected: lead].',
    );
    assert.match(clearedPushNote({ kind: 'lead', lead: 'boss' }, ['main', 'master'], 'lead'), /^teamrig let this push to a protected branch \(main, master\) through:/);
  });

  it('refuses an unapproved push, saying how to ask the lead, with its own reason', async () => {
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git push origin main'), lead(NONE)));
    assert.deepEqual([decision, reason], ['deny', unclearedPushReason(NONE, ['main'], 'lead')]);
    assert.equal(
      unclearedPushReason(NONE, ['main', 'master'], 'lead'),
      "This push to a protected branch (main, master) needs a lead's approval, not the human's: boss has approved no waiting task of alpha's. " +
        'Ask on the register: `teamrig set <task> --status waiting --waits approval:boss --note "<branch, what it lands, its tests>"`, ' +
        'take your next task, and push once boss approves it (`teamrig approve`). [pushGuard.pushToProtected]',
    );
  });

  it('reads no clearance for a branch push, a force-push, a leased push or a line it cannot read, which keep their verdicts', async () => {
    const guarded = lead({ kind: 'lead', lead: 'boss' });
    assert.equal(await pushGuardOutput(payload('git push origin feature'), guarded), '');
    assert.equal(decisionOf(await pushGuardOutput(payload('git push -f origin main'), guarded)), 'deny');
    assert.deepEqual(hookOutput(await pushGuardOutput(payload('git push --force-with-lease origin main'), guarded)), { decision: 'deny', reason: `${leasedReason(['main'])} ${ASK_REFUSED_NOTE}` });
    assert.equal(hookOutput(await pushGuardOutput(payload('git push $ARGS'), guarded)).decision, 'deny');
    assert.equal(guarded.clearance.mock.callCount(), 0);
  });

  it('lists large commits in the note under the warn gate, and refuses them under refuse before reading the clearance', async () => {
    const big = { sha: 'b'.repeat(40), subject: 'Rewrite the store', body: '', files: [{ path: 'src/store.ts', added: 900, deleted: 0 }] };
    const sending = (gate: CommitGate) => ({ ...lead({ kind: 'lead', lead: 'boss' }), commits: { ...DEFAULT_COMMITS, gate }, commitLog: { between: () => ({ kind: 'listed', commits: [big] }) } } satisfies PushGuardEnv);
    assert.match(noteOf(await pushGuardOutput(payload('git push origin HEAD:main'), sending('warn'))), /pushes unasked \[pushGuard\.pushToProtected: lead\]\. 1 commit\(s\) go over/);
    const refusing = sending('refuse');
    assert.match(hookOutput(await pushGuardOutput(payload('git push origin HEAD:main'), refusing)).reason, /^This push to a protected branch \(main\) is refused: 1 commit\(s\) go over/);
    assert.equal(refusing.clearance.mock.callCount(), 0);
  });
});

describe('pushGuardOutput: pushToProtected gated (T858)', () => {
  const gated = (clearance: PushClearance) => ({ ...env(), pushToProtected: 'gated', clearance: mock.fn(async (): Promise<PushClearance> => clearance) }) satisfies PushGuardEnv;
  const NONE: Extract<PushClearance, { readonly kind: 'none' }> = { kind: 'none', approver: 'boss', why: "boss has approved no waiting task of alpha's" };

  it('clears a hand push as lead does, naming gated in the note', async () => {
    assert.equal(
      noteOf(await pushGuardOutput(payload('git push origin main'), gated({ kind: 'lead', lead: 'boss' }))),
      'teamrig let this push to a protected branch (main) through: the lead (boss) pushes unasked [pushGuard.pushToProtected: gated].',
    );
    assert.match(noteOf(await pushGuardOutput(payload('git push origin main'), gated({ kind: 'approved', by: 'boss', task: 'T7' }))), /: boss approved T7; .* \[pushGuard\.pushToProtected: gated\]\.$/);
  });

  it('refuses an uncleared push, pointing at teamrig merge, with its own reason', async () => {
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git push origin main'), gated(NONE)));
    assert.deepEqual([decision, reason], ['deny', unclearedPushReason(NONE, ['main'], 'gated')]);
    assert.equal(
      unclearedPushReason(NONE, ['main'], 'gated'),
      "This push to a protected branch (main) needs a lead's approval, not the human's: boss has approved no waiting task of alpha's. " +
        'Merge the branch with `teamrig merge` instead: a change that holds the self-merge gates merges with no approval, ' +
        "and one that misses a gate is held for a leader's, saying how to ask. [pushGuard.pushToProtected: gated]",
    );
  });
});

describe('pushToProtectedOf', () => {
  it("uses the team's choice when the config loads, else asks", async () => {
    const config = testConfig({ pushGuard: { pushToProtected: 'allow' } });
    assert.equal(pushToProtectedOf({ status: 'loaded', path: 'c.json', config, issues: [], warnings: [] }), 'allow');
    assert.equal(pushToProtectedOf({ status: 'loaded', path: 'c.json', config: testConfig(), issues: [], warnings: [] }), 'ask');
    assert.equal(pushToProtectedOf({ status: 'missing', path: 'c.json' }), 'ask');
    assert.equal(pushToProtectedOf({ status: 'unreadable', path: 'c.json', issue: { path: '', message: 'bad' } }), 'ask');
    assert.equal(pushToProtectedOf(undefined), 'ask');
  });
});

describe('protectedBranchesOf', () => {
  it("uses the team's branches when the config loads, else the defaults", async () => {
    const config = testConfig({ pushGuard: { protectedBranches: ['trunk'] } });
    assert.deepEqual(protectedBranchesOf({ status: 'loaded', path: 'c.json', config, issues: [], warnings: [] }), ['trunk']);
    assert.deepEqual(protectedBranchesOf({ status: 'missing', path: 'c.json' }), ['main', 'master']);
    assert.deepEqual(protectedBranchesOf({ status: 'unreadable', path: 'c.json', issue: { path: '', message: 'bad' } }), ['main', 'master']);
  });
});

describe('pushGuardOutput: the commits gate', () => {
  const big = { sha: 'b'.repeat(40), subject: 'Rewrite the store', body: '', files: [{ path: 'src/store.ts', added: 900, deleted: 0 }] };
  const small = { sha: 's'.repeat(40), subject: 'Fix a typo', body: '', files: [{ path: 'src/a.ts', added: 1, deleted: 1 }] };

  /** `unknown`: git cannot list the range; `unanswered`: git gave no answer for it. */
  function gated(gate: CommitGate, commits: readonly CommitStat[] | 'unknown' | 'unanswered' = [big, small]) {
    const range: CommitRange =
      commits === 'unknown' ? { kind: 'refused' } : commits === 'unanswered' ? { kind: 'unanswered', reason: 'stopped by SIGTERM' } : { kind: 'listed', commits };
    const between = mock.fn((_dir: string, _base: string, _tip: string): CommitRange => range);
    return { env: { ...env(), commits: { ...DEFAULT_COMMITS, gate }, commitLog: { between } } satisfies PushGuardEnv, between };
  }

  it('warn: refuses, listing each large commit once across the updates, before the route', async () => {
    const { env: warn, between } = gated('warn');
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git push origin HEAD:main feature:main'), warn));
    assert.equal(decision, 'deny');
    assert.match(reason, /^This push updates a protected branch \(main\)/);
    assert.match(reason, /1 commit\(s\) go over 400 changed non-test lines .*bbbbbbb "Rewrite the store" \(900 line\(s\), 1 file\(s\)\)\..* teamrig guards never ask a person/);
    assert.ok(reason.endsWith(ASK_REFUSED_NOTE), reason);
    assert.deepEqual(
      between.mock.calls.map((call) => call.arguments),
      [
        [resolve('/work/app'), 'origin/main', 'HEAD'],
        [resolve('/work/app'), 'origin/main', 'feature'],
      ],
    );
  });

  it('refuse: refuses a push that sends a large commit, and only asks without one', async () => {
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git push origin HEAD:main'), gated('refuse').env));
    assert.equal(decision, 'deny');
    assert.match(reason, /^This push to a protected branch \(main\) is refused: 1 commit\(s\) go over/);
    assert.equal(hookOutput(await pushGuardOutput(payload('git push origin HEAD:main'), gated('refuse', [small]).env)).decision, 'deny');
  });

  it('allow: refuses a push that sends a large commit under refuse, and lists them in the note under warn', async () => {
    const refused = hookOutput(await pushGuardOutput(payload('git push origin HEAD:main'), { ...gated('refuse').env, pushToProtected: 'allow' }));
    assert.equal(refused.decision, 'deny');
    assert.match(refused.reason, /^This push to a protected branch \(main\) is refused: 1 commit\(s\) go over/);
    const warned = noteOf(await pushGuardOutput(payload('git push origin HEAD:main'), { ...gated('warn').env, pushToProtected: 'allow' }));
    assert.match(warned, /^teamrig did not ask about this push to a protected branch \(main\): pushGuard\.pushToProtected is allow\. 1 commit\(s\) go over/);
    const quiet = noteOf(await pushGuardOutput(payload('git push origin HEAD:main'), { ...gated('refuse', [small]).env, pushToProtected: 'allow' }));
    assert.equal(quiet, allowedPushNote(['main']));
  });

  it('allow: lists the large commits in the doubt question of a line it partly cannot read', async () => {
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git push origin HEAD:main; git push $ARGS'), { ...gated('warn').env, pushToProtected: 'allow' }));
    assert.equal(decision, 'deny');
    assert.match(reason, /^The guard cannot tell .* 1 commit\(s\) go over/);
  });

  it('never reads the log when the gate is off, the push is refused anyway, or nothing is protected', async () => {
    for (const [gate, command] of [
      ['off', 'git push origin HEAD:main'],
      ['refuse', 'git push -f origin main'],
      ['refuse', 'git push origin feature'],
    ] as const) {
      const { env: gatedEnv, between } = gated(gate);
      await pushGuardOutput(payload(command), gatedEnv);
      assert.equal(between.mock.callCount(), 0, `${gate}: ${command}`);
    }
  });

  it('asks as usual when git cannot list the commits or gives no answer for them (#1523)', async () => {
    for (const commits of ['unknown', 'unanswered'] as const) {
      const { decision, reason } = hookOutput(await pushGuardOutput(payload('git push origin HEAD:main'), gated('refuse', commits).env));
      assert.equal(decision, 'deny', commits);
      assert.doesNotMatch(reason, /commit\(s\) go over/);
    }
  });
});

describe('commitsOf', () => {
  it("uses the team's rule when the config loads, else the defaults", async () => {
    const config = testConfig({ commits: { gate: 'refuse' } });
    assert.equal(commitsOf({ status: 'loaded', path: 'c.json', config, issues: [], warnings: [] }).gate, 'refuse');
    assert.deepEqual(commitsOf({ status: 'missing', path: 'c.json' }), DEFAULT_COMMITS);
  });
});

describe('pushGuardOutput: skipped hooks', () => {
  const skipping = (skipHooks: SkipHooks): PushGuardEnv => ({ ...env(), skipHooks });

  it('refuses a git command run without the hooks under deny, naming each skip and the switch', async () => {
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git add -A && git commit --no-verify -m fix && HUSKY=0 git push origin feature'), skipping('deny')));
    assert.equal(decision, 'deny');
    assert.equal(reason, skipHooksReason([
      { dir: resolve('/work/app'), subcommand: 'commit', by: '--no-verify', doubt: false },
      { dir: resolve('/work/app'), subcommand: 'push', by: 'HUSKY=0', doubt: false },
    ]));
    assert.equal(
      reason,
      "teamrig commit guard: this runs git without the repository's hooks: git commit (--no-verify), git push (HUSKY=0). The hooks are the " +
        "repository's own checks: let them run and fix what they report; if a hook itself is broken, tell the lead. [commitGuard.skipHooks]",
    );
  });

  it('asks under ask, keeps refusing a force-push to a protected branch, and emits nothing under allow', async () => {
    assert.deepEqual(hookOutput(await pushGuardOutput(payload('git commit -n -m fix'), skipping('ask'))).decision, 'deny');
    const forced = hookOutput(await pushGuardOutput(payload('git push --no-verify -f origin main'), skipping('ask')));
    assert.equal(forced.decision, 'deny');
    assert.match(forced.reason, /^Force-pushing, mirroring or deleting a protected branch \(main\)/);
    assert.equal(await pushGuardOutput(payload('git commit --no-verify -m fix'), skipping('allow')), '');
    assert.equal(decisionOf(await pushGuardOutput(payload('git push --no-verify origin main'), skipping('allow'))), 'deny', 'allow leaves the push question');
  });

  it('refuses one even when no branch is protected, in PowerShell too, and leaves a line whose hooks run', async () => {
    const unguarded: PushGuardEnv = { ...env(), protectedBranches: [] };
    assert.equal(hookOutput(await pushGuardOutput(payload('git commit -nm fix'), unguarded)).decision, 'deny');
    assert.equal(hookOutput(await pushGuardOutput(payload('git -c core.hooksPath=NUL commit -m fix', { tool_name: 'PowerShell' }), env())).decision, 'deny');
    for (const command of ['git commit -m "skip --no-verify next time"', 'git push -n origin feature', 'git config --get core.hooksPath', 'git commit -m "$msg"']) {
      assert.equal(await pushGuardOutput(payload(command), env()), '', command);
    }
  });

  it('refuses a word only known when it runs that may turn the hooks off as a question, saying how to write it (T4163)', async () => {
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git commit -m fix $FLAGS'), skipping('deny')));
    assert.equal(decision, 'deny');
    const doubt = { dir: resolve('/work/app'), subcommand: 'commit', by: '$FLAGS', doubt: true };
    assert.equal(reason, `${skipHooksReason([doubt])} ${ASK_REFUSED_NOTE}`);
    assert.match(reason, /^teamrig commit guard: a word only known when it runs may turn the repository's hooks off: git commit \(\$FLAGS\)\. Write that word out, give an option's value in double quotes in bash \(-m "\$msg"\), or put a path or a branch after --\. /);
  });

  it('names a written skip before a doubt and holds the line as skipHooks says', () => {
    const written = { dir: resolve('/work/app'), subcommand: 'commit', by: '--no-verify', doubt: false };
    const doubt = { dir: resolve('/work/app'), subcommand: 'push', by: '$B', doubt: true };
    assert.match(skipHooksReason([doubt, written]), /^teamrig commit guard: this runs git without the repository's hooks: git commit \(--no-verify\)\. A word only known when it runs may turn the repository's hooks off: git push \(\$B\)\./);
    assert.equal(skipHooksHold('deny', [written, doubt]), 'deny');
    assert.equal(skipHooksHold('ask', [written]), 'ask');
    assert.equal(skipHooksHold('deny', [doubt]), 'ask');
  });
});

describe('pushGuardOutput: credential exposures (T5110)', () => {
  it('refuses a line that changes how git connects or whom it hands credentials, under every switch, naming each setting', async () => {
    const lax: PushGuardEnv = { ...env(), protectedBranches: [], skipHooks: 'allow', pushToProtected: 'allow' };
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git -c http.sslVerify=false push origin feature && GIT_TRACE_CURL=1 git fetch'), lax));
    assert.equal(decision, 'deny');
    assert.equal(reason, credentialExposureReason([
      { dir: resolve('/work/app'), subcommand: 'push', by: '-c http.sslVerify=false' },
      { dir: resolve('/work/app'), subcommand: 'fetch', by: 'GIT_TRACE_CURL=1' },
    ]));
    assert.equal(
      reason,
      'teamrig push guard: this changes how git connects to a remote or which helpers get its credentials: git push (-c http.sslVerify=false), ' +
        "git fetch (GIT_TRACE_CURL=1). TLS checks, proxies, trusted certificates, wire tracing and credential helpers stay as the user's own git " +
        'config sets them; run the command without that setting. If a remote truly needs a change there, the human makes it outside the session.',
    );
    assert.equal(hookOutput(await pushGuardOutput(payload('git config --global credential.helper store', { tool_name: 'PowerShell' }), env())).decision, 'deny');
  });

  it('refuses one before a hook skip, and leaves a setting on a command that reaches no remote', async () => {
    const { reason } = hookOutput(await pushGuardOutput(payload('GIT_SSL_NO_VERIFY=1 git push --no-verify origin feature'), env()));
    assert.match(reason, /^teamrig push guard: this changes how git connects/);
    assert.equal(await pushGuardOutput(payload('git -c http.sslVerify=false log && git push origin feature'), env()), '');
  });
});

describe('pushGuardOutput: credential helpers after teamrig\'s (T5110)', () => {
  const URL = 'https://example.test/team';
  const WIRED: readonly HelperEntry[] = [
    { key: `credential.${URL}.helper`, value: '' },
    { key: `credential.${URL}.helper`, value: "!'/opt/node' '/opt/teamrig/main.js' git-credential" },
  ];
  const listing = (entries: GitRead<readonly HelperEntry[]>) => {
    const entriesOf = mock.fn((_dir: string): GitRead<readonly HelperEntry[]> => entries);
    return { env: { ...env(), helpers: { entries: entriesOf } } satisfies PushGuardEnv, entriesOf };
  };

  it('refuses a command that reaches a remote from a repository listing a helper after teamrig\'s, saying how to clear it', async () => {
    const { env: guarded } = listing({ ok: true, value: [...WIRED, { key: 'credential.helper', value: 'store' }] });
    const dir = resolve('/work/app');
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git fetch origin'), guarded));
    assert.equal(decision, 'deny');
    assert.equal(reason, helperChainReason(dir, [{ url: URL, by: 'credential.helper store' }]));
    assert.equal(
      reason,
      `teamrig push guard: git in ${dir} lists a credential helper beside teamrig's own for the same remote: credential.helper store. ` +
        "git would hand that helper the key teamrig's helper gives. Remove that helper from the config that sets it, or start over " +
        `with \`git -C ${dir} config --local --remove-section credential.${URL}\` and wire teamrig's helper again with \`teamrig worktree add\`.`,
    );
  });

  it('holds a command back when git does not list the helpers, and reads each folder once', async () => {
    const { env: unread, entriesOf } = listing({ ok: false, reason: 'stopped by SIGTERM' });
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git fetch && git pull'), unread));
    assert.equal(decision, 'deny');
    assert.ok(reason.startsWith(helperChainDoubt(resolve('/work/app'), 'stopped by SIGTERM')), reason);
    assert.ok(reason.endsWith(` ${ASK_REFUSED_NOTE}`), reason);
    assert.equal(entriesOf.mock.callCount(), 1);
  });

  it('keeps the refusal a push to a protected branch earns anyway, in place of the doubt about unread helpers', async () => {
    const { env: unread, entriesOf } = listing({ ok: false, reason: 'not a git repository' });
    // The folder a clone on the same line makes does not exist when the hook reads it.
    const line = 'git clone https://example.test/team/a.git x && git -C x push -f origin HEAD:main';
    const { decision, reason } = hookOutput(await pushGuardOutput(payload(line), unread));
    assert.deepEqual(entriesOf.mock.calls.map((call) => call.arguments[0]), [resolve('/work/app/x')]);
    assert.equal(decision, 'deny');
    assert.equal(reason, hookOutput(await pushGuardOutput(payload(line), env())).reason);
    assert.ok(!reason.startsWith(helperChainDoubt(resolve('/work/app/x'), 'not a git repository')), reason);
    assert.ok(!reason.endsWith(ASK_REFUSED_NOTE), reason);
  });

  it('keeps an uncleared push refusal under pushToProtected lead, and the doubt over a cleared push note', async () => {
    const NONE: Extract<PushClearance, { readonly kind: 'none' }> = { kind: 'none', approver: 'boss', why: 'no approval' };
    const under = (clearance: PushClearance): PushGuardEnv => ({ ...listing({ ok: false, reason: 'stopped by SIGTERM' }).env, pushToProtected: 'lead', clearance: async () => clearance });
    const uncleared = hookOutput(await pushGuardOutput(payload('git push origin main'), under(NONE)));
    assert.deepEqual([uncleared.decision, uncleared.reason], ['deny', unclearedPushReason(NONE, ['main'], 'lead')]);
    const cleared = hookOutput(await pushGuardOutput(payload('git push origin main'), under({ kind: 'lead', lead: 'boss' })));
    assert.equal(cleared.decision, 'deny');
    assert.ok(cleared.reason.startsWith(helperChainDoubt(resolve('/work/app'), 'stopped by SIGTERM')), cleared.reason);
  });

  it('refuses for a later helper before reading the clearance', async () => {
    const clearance = mock.fn(async (): Promise<PushClearance> => ({ kind: 'lead', lead: 'boss' }));
    const guarded: PushGuardEnv = { ...listing({ ok: true, value: [...WIRED, { key: 'credential.helper', value: 'store' }] }).env, pushToProtected: 'lead', clearance };
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git push origin main'), guarded));
    assert.deepEqual([decision, reason], ['deny', helperChainReason(resolve('/work/app'), [{ url: URL, by: 'credential.helper store' }])]);
    assert.equal(clearance.mock.callCount(), 0);
  });

  it('reads no helpers for a command that reaches no remote, or a clone', async () => {
    const { env: unread, entriesOf } = listing({ ok: false, reason: 'not asked' });
    for (const command of ['git status', 'git commit -m x', 'git clone https://example.test/team/a.git', 'git -C "$DIR" status']) {
      assert.equal(await pushGuardOutput(payload(command), unread), '', command);
    }
    assert.equal(entriesOf.mock.callCount(), 0);
  });

  it('holds back a remote command from a folder only known when the line runs, whose config it cannot read', async () => {
    const { env: wired, entriesOf } = listing({ ok: true, value: WIRED });
    const { decision, reason } = hookOutput(await pushGuardOutput(payload('git -C "$(cat dir.txt)" fetch origin'), wired));
    assert.equal(decision, 'deny');
    assert.ok(reason.startsWith(UNKNOWN_FOLDER_DOUBT), reason);
    assert.ok(reason.endsWith(` ${ASK_REFUSED_NOTE}`), reason);
    assert.equal(entriesOf.mock.callCount(), 0);
  });

  it('asks about a push and the doubt about its helpers as one question, the push first', async () => {
    const { env: unread } = listing({ ok: false, reason: 'stopped by SIGTERM' });
    const line = 'git push origin main';
    const alone = hookOutput(await pushGuardOutput(payload(line), env()));
    assert.ok(alone.reason.endsWith(` ${ASK_REFUSED_NOTE}`), alone.reason);
    const pushReason = alone.reason.slice(0, -` ${ASK_REFUSED_NOTE}`.length);
    const joined = hookOutput(await pushGuardOutput(payload(line), unread));
    const doubt = helperChainDoubt(resolve('/work/app'), 'stopped by SIGTERM');
    assert.deepEqual([joined.decision, joined.reason], ['deny', `${pushReason} ${doubt} ${ASK_REFUSED_NOTE}`]);
    const dynamic = hookOutput(await pushGuardOutput(payload('git -C "$REPO" push'), env()));
    assert.match(dynamic.reason, /^The guard cannot tell whether this command pushes to a protected branch \(main\): the folder it runs in is only known when it runs\./);
    assert.ok(dynamic.reason.endsWith(` ${UNKNOWN_FOLDER_DOUBT} ${ASK_REFUSED_NOTE}`), dynamic.reason);
  });

  it("keeps what the push's question hinges on when the doubt about its helpers joins it (T7454)", async () => {
    const { env: unread } = listing({ ok: false, reason: 'stopped by SIGTERM' });
    const reply = await pushGuardReply(hookEventOf(payload('git push origin main'), 'linux'), unread);
    assert.ok(reply?.verdict?.kind === 'deny');
    assert.deepEqual(reply.verdict.reached, ['origin/main']);
  });

  it('reads the folder a literal variable names, and refuses for a later helper there over a doubt about another folder', async () => {
    const { env: guarded, entriesOf } = listing({ ok: true, value: [...WIRED, { key: 'credential.helper', value: 'store' }] });
    const dir = resolve('/work/app/repo');
    const literal = hookOutput(await pushGuardOutput(payload('d=repo; git -C "$d" fetch origin'), guarded));
    assert.deepEqual([literal.decision, literal.reason], ['deny', helperChainReason(dir, [{ url: URL, by: 'credential.helper store' }])]);
    assert.deepEqual(entriesOf.mock.calls.map((call) => call.arguments[0]), [dir]);
    const both = hookOutput(await pushGuardOutput(payload('git -C "$X" fetch && git -C repo fetch'), guarded));
    assert.deepEqual([both.decision, both.reason], ['deny', helperChainReason(dir, [{ url: URL, by: 'credential.helper store' }])]);
  });

  it('lets a command through from a repository listing only teamrig\'s wiring', async () => {
    const { env: wired } = listing({ ok: true, value: WIRED });
    assert.equal(await pushGuardOutput(payload('git fetch origin'), wired), '');
  });
});

describe('pushGuardOutput: a Bash line on Windows (T2319)', () => {
  /** A run of n backslashes; on Windows bash receives each run not before a double quote halved, rounded up. */
  const bs = (n: number): string => '\\'.repeat(n);
  const onWindows = (input: JsonRecord, branch = 'feature'): Promise<string> => pushGuardOutput(input, env(branch), 'win32');
  const hiddenSeparator = (command: string): string => `echo a${bs(3)}; ${command}`;
  const hiddenBacktick = (command: string): string => `echo "p${bs(3)}\`${command}; echo ${bs(3)}\`q"`;

  it('asks about a push bash runs behind a separator or backtick the line as written escapes', async () => {
    for (const command of [hiddenSeparator('git push origin HEAD:main'), hiddenBacktick('git push origin HEAD:main')]) {
      assert.equal(decisionOf(await onWindows(payload(command))), 'deny', command);
      assert.equal(await pushGuardOutput(payload(command), env()), '', `off Windows bash runs the line as written: ${command}`);
    }
  });

  it('keeps the strictest reading: a hidden force-push and a hidden skip of the hooks are refused', async () => {
    const forced = hookOutput(await onWindows(payload(hiddenSeparator('git push --force origin main'))));
    assert.equal(forced.decision, 'deny');
    assert.match(forced.reason, /^Force-pushing, mirroring or deleting a protected branch \(main\)/);
    const skipped = hookOutput(await onWindows(payload(hiddenSeparator('git commit --no-verify -m fix'))));
    assert.equal(skipped.decision, 'deny');
    assert.match(skipped.reason, /git commit \(--no-verify\)/);
  });

  it("judges each reading alone, so the written line's checkout never moves the branch of the halved line's push", async () => {
    const written = `echo a${bs(2)}; git checkout -b topic; git push origin HEAD`;
    assert.equal(await pushGuardOutput(payload(written), env('main')), '', 'as written, the push sends the new topic branch');
    assert.equal(decisionOf(await pushGuardOutput(payload(`echo a${bs(1)}; git checkout -b topic; git push origin HEAD`), env('main'))), 'deny', 'as bash receives it, the checkout is echoed');
    assert.equal(decisionOf(await onWindows(payload(written), 'main')), 'deny');
  });

  it('leaves a line whose readings both only push a feature branch or run no git, and a PowerShell line as written', async () => {
    for (const command of [`grep 'a${bs(4)}b' f`, `echo a${bs(3)}; git push origin feature`, `git log --grep 'x${bs(2)}y'`]) {
      assert.equal(await onWindows(payload(command)), '', command);
    }
    assert.equal(await onWindows(payload(`echo a${bs(3)}; git status`, { tool_name: 'PowerShell' })), '');
  });
});

describe('pushGuardOutput: never asks (T3356)', () => {
  const refusing = (overrides: Partial<PushGuardEnv> = {}): PushGuardEnv => ({ ...env(), ...overrides });

  it('refuses a push it cannot read, a leased push and a git command without hooks under ask, each with the note', async () => {
    const cases: readonly (readonly [string, PushGuardEnv])[] = [
      ['git push $ARGS', refusing()],
      ['git push --force-with-lease origin main', refusing({ pushToProtected: 'allow' })],
      ['git commit -n -m fix', refusing({ skipHooks: 'ask' })],
    ];
    for (const [command, judged] of cases) {
      const { decision, reason } = hookOutput(await pushGuardOutput(payload(command), judged));
      assert.equal(decision, 'deny', command);
      assert.ok(reason.endsWith(` ${ASK_REFUSED_NOTE}`), command);
    }
  });

  it('keeps a refusal as it was and lets an allowed push through with its note', async () => {
    const forced = hookOutput(await pushGuardOutput(payload('git push -f origin main'), refusing()));
    assert.equal(forced.decision, 'deny');
    assert.ok(!forced.reason.includes(ASK_REFUSED_NOTE), forced.reason);
    const allowed: unknown = JSON.parse(await pushGuardOutput(payload('git push origin main'), refusing({ pushToProtected: 'allow' })));
    assert.deepEqual(allowed, { systemMessage: allowedPushNote(['main']) });
  });
});

describe('skipHooksOf', () => {
  it("uses the team's choice when the config loads, else refuses", async () => {
    const config = testConfig({ commitGuard: { skipHooks: 'ask' } });
    assert.equal(skipHooksOf({ status: 'loaded', path: 'c.json', config, issues: [], warnings: [] }), 'ask');
    assert.equal(skipHooksOf({ status: 'loaded', path: 'c.json', config: testConfig(), issues: [], warnings: [] }), 'deny');
    assert.equal(skipHooksOf({ status: 'missing', path: 'c.json' }), 'deny');
    assert.equal(skipHooksOf({ status: 'unreadable', path: 'c.json', issue: { path: '', message: 'bad' } }), 'deny');
    assert.equal(skipHooksOf(undefined), 'deny');
  });
});

describe('pushGuardReply: what a held-back line hinges on, for refusal triage (T7454)', () => {
  const reachedOf = async (command: string, guardEnv: PushGuardEnv): Promise<readonly string[] | undefined> => {
    const reply = await pushGuardReply(hookEventOf(payload(command), 'linux'), guardEnv);
    return reply?.verdict?.kind === 'deny' ? reply.verdict.reached : undefined;
  };

  it("names the push's refspec and flag on a refusal, and the word it could not read on a doubt", async () => {
    assert.deepEqual(await reachedOf('git push -f origin main', env()), ['main', '--force']);
    assert.deepEqual(await reachedOf('git push $ARGS', env()), ['$ARGS']);
  });

  it('names each remote branch a held normal push updates, under ask and an uncleared lead push', async () => {
    assert.deepEqual(await reachedOf('git push origin main', env()), ['origin/main']);
    const lead = { ...env(), pushToProtected: 'lead', clearance: async (): Promise<PushClearance> => ({ kind: 'none', approver: 'boss', why: 'no approval' }) } satisfies PushGuardEnv;
    assert.deepEqual(await reachedOf('git push origin HEAD:main', lead), ['origin/main']);
  });

  it('names each hook skip once', async () => {
    assert.deepEqual(await reachedOf('git commit --no-verify -m a && git commit --no-verify -m b && HUSKY=0 git push origin feature', env()), ['--no-verify', 'HUSKY=0']);
  });
});

describe('pushGuardReply in a working folder that does not exist (#3642)', () => {
  it('names the missing working folder in the refusal reason instead of spawnSync git ENOENT', async () => {
    const base = mkdtempSync(join(tmpdir(), 'teamrig-hook-missing-'));
    const missing = join(base, 'gone');
    try {
      const reply = hookOutput(
        await pushGuardOutput(
          { tool_name: 'Bash', cwd: missing, tool_input: { command: 'git ship' } },
          { ...env(), repo: GIT_CLI },
          process.platform,
        ),
      );
      assert.equal(reply.decision, 'deny');
      assert.ok(reply.reason.includes(`the working folder does not exist: ${missing}`), reply.reason);
      assert.doesNotMatch(reply.reason, /ENOENT|spawnSync|did not answer/u);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../core/guards.ts';
import type { FileRoutes } from '../ports/host/index.ts';
import { editEventOf, hookEventOf, replyText } from '../testing/host.ts';
import { passRecordGuardReply, passRecordReach as reachOf, passRecordReason } from './pass-record-guard.ts';

const RECORD = 'C:/work/repo/.git/local-ci/0123abcd.json';
const HOME = 'C:/Users/someone';
/** A host with its own file read and search tools, as Claude Code's shape names them. */
const HOST_ROUTES: FileRoutes = { read: 'the Read tool', search: 'the Grep tool' };

const call = (tool_name: string, tool_input: Record<string, string>): JsonRecord => ({ hook_event_name: 'PreToolUse', tool_name, tool_input });
const shell = (command: string, tool = 'Bash'): JsonRecord => call(tool, { command });

/** The guard on a hook payload, as the shipped host reads it. */
const passRecordReach = (payload: JsonRecord): string | undefined => reachOf(hookEventOf(payload), HOME);
/** What the hook prints for a payload. */
const passRecordGuardOutput = (payload: JsonRecord): string => replyText('tool-start', passRecordGuardReply(hookEventOf(payload), HOME, HOST_ROUTES));

describe('passRecordReach', () => {
  it('names a file tool writing in the records folder, whatever its slashes, case or root', () => {
    assert.equal(passRecordReach(call('Write', { file_path: RECORD })), `this Write writes ${RECORD}, in the folder of the trees' pass records`);
    for (const [tool, field, path] of [
      ['Edit', 'file_path', 'C:\\work\\repo\\.git\\local-ci\\0123abcd.json'],
      ['MultiEdit', 'file_path', '.git/local-ci/0123abcd.json'],
      ['NotebookEdit', 'notebook_path', 'local-ci/notes.ipynb'],
      ['Write', 'file_path', 'C:/work/repo/.git/LOCAL-CI/0123abcd.json'],
    ] as const) {
      assert.match(passRecordReach(call(tool, { [field]: path })) ?? '', new RegExp(`^this ${tool} writes `), path);
    }
  });

  it('names an edit of several files when any one is in the records folder, not only the first', () => {
    const other = { path: 'C:/work/repo/src/a.ts', texts: ['x'], change: undefined };
    const record = { path: RECORD, texts: ['{}'], change: undefined };
    assert.equal(reachOf(editEventOf({ tool_name: 'apply_patch' }, [other, record]), HOME), `this apply_patch writes ${RECORD}, in the folder of the trees' pass records`);
    assert.equal(reachOf(editEventOf({ tool_name: 'apply_patch' }, [other, { ...other, path: undefined }]), HOME), undefined);
  });

  it('passes a file tool writing anywhere else, the code that names the folder too', () => {
    for (const path of ['C:/work/repo/src/push-guard/pass-record.ts', 'C:/work/my-local-ci/a.json', 'C:/work/local-ci-tools/a.json', 'C:/work/repo/.git/local-ci']) {
      assert.equal(passRecordReach(call('Write', { file_path: path })), undefined, path);
    }
  });

  it('names a shell line that names the folder, a write built in inline code too', () => {
    for (const [command, tool] of [
      ['echo {} > .git/local-ci/0123abcd.json', 'Bash'],
      ['Remove-Item .git\\local-ci\\0123abcd.json', 'PowerShell'],
      [`node -e "require('fs').writeFileSync(require('path').join(d, 'local-ci', t + '.json'), '{}')"`, 'Bash'],
      ['cp record.json "$(git rev-parse --git-common-dir)/Local-CI/"', 'Bash'],
    ] as const) {
      assert.equal(passRecordReach(shell(command, tool)), `this ${tool} line names local-ci, the folder of the trees' pass records`, command);
    }
  });

  it('passes a shell line that does not name it: the runner, a push, a longer name', () => {
    for (const command of ['node tools/ci/local.ts', 'git push origin topic', 'ls my-local-ci-tool', 'npm run local-ci-check']) {
      assert.equal(passRecordReach(shell(command)), undefined, command);
    }
  });

  it("passes a teamrig record command's prose that names the folder: text the register stores (T6785)", () => {
    for (const [command, tool] of [
      [`teamrig add --owner tr-guards --description 'the guard refused a line naming local-ci'`, 'Bash'],
      [`teamrig inbox add teamrig --text "a record in .git/local-ci/ looked stale"`, 'Bash'],
      [`teamrig set T1 --status verifying --note 'local-ci record written'; teamrig update T1 --proof 'local-ci'`, 'Bash'],
      [`teamrig add --owner tr-guards --description 'names local-ci'`, 'PowerShell'],
    ] as const) {
      assert.equal(passRecordReach(shell(command, tool)), undefined, command);
    }
  });

  it("names a teamrig line that reaches the folder outside its prose, or whose prose runs, or that is not teamrig's", () => {
    for (const command of [
      `teamrig add --description 'x' > .git/local-ci/0123abcd.json`,
      `teamrig add --owner local-ci --description 'x'`,
      `teamrig add --description "$(cp a .git/local-ci/)"`,
      `teamrig add --description 'local-ci' && cp a .git/local-ci/`,
      `./teamrig add --description 'local-ci'`,
      `npx teamrig add --description 'local-ci'`,
      `teamrig gh -- api repos/x --description 'local-ci'`,
    ]) {
      assert.equal(passRecordReach(shell(command)), `this Bash line names local-ci, the folder of the trees' pass records`, command);
    }
  });

  it('passes the tools that only read, and a call it cannot read', () => {
    assert.equal(passRecordReach(call('Read', { file_path: RECORD })), undefined);
    assert.equal(passRecordReach(call('Grep', { pattern: 'local-ci', path: 'src' })), undefined);
    assert.equal(passRecordReach({ tool_name: 'Write' }), undefined);
    assert.equal(passRecordReach({ tool_name: 'Bash', tool_input: { command: 1 } }), undefined);
    assert.equal(passRecordReach({ tool_input: { command: 'cat .git/local-ci/x.json' } }), undefined);
  });

  it('passes a line that only runs teamrig view on a record, and refuses one that also writes (T7703)', () => {
    assert.equal(passRecordReach(shell(`teamrig view ${RECORD}`)), undefined);
    assert.equal(passRecordReach(shell('teamrig view .git\\local-ci --lines 1-20', 'PowerShell')), undefined);
    for (const command of [`teamrig view ${RECORD} > ${RECORD}`, `teamrig view ${RECORD}; rm ${RECORD}`, `./teamrig view ${RECORD}`]) {
      assert.equal(passRecordReach(shell(command)), `this Bash line names local-ci, the folder of the trees' pass records`, command);
    }
  });
});

describe('passRecordGuardReply', () => {
  it('refuses a call that reaches a record, with the reason', () => {
    const reach = `this Write writes ${RECORD}, in the folder of the trees' pass records`;
    assert.deepEqual(JSON.parse(passRecordGuardOutput(call('Write', { file_path: RECORD }))), {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: passRecordReason(reach, HOST_ROUTES) },
    });
  });

  it('gives no reply for a call that does not, or an event with no call', () => {
    assert.equal(passRecordGuardOutput(shell('git status')), '');
    assert.equal(passRecordGuardReply(hookEventOf(shell('git status')), HOME, HOST_ROUTES), undefined);
    assert.equal(passRecordGuardReply(hookEventOf({ hook_event_name: 'PreToolUse' }), HOME, HOST_ROUTES), undefined);
  });

  it("says what to do instead, naming teamrig view and the host's own read and search tools, and that it is not to be routed around (T7703)", () => {
    const reason = passRecordReason('this Bash line names local-ci', HOST_ROUTES);
    assert.match(reason, /^teamrig pass-record guard: this Bash line names local-ci\. Only the repo's local runner writes a record/);
    assert.match(reason, /read a record with `teamrig view <path>` or the Read tool and search code with the Grep tool\./);
    assert.match(reason, /Do not retry this or route around it/);
  });

  it("names only teamrig view and a shell search on a host with no file tools of its own, never another host's tool (T7703)", () => {
    const reason = passRecordReason('this Bash line names local-ci', undefined);
    assert.match(reason, /read a record with `teamrig view <path>` and search code with a shell search/);
    assert.doesNotMatch(reason, /Read tool|Grep tool/);
  });

  it('names the record a write reaches, or the folder a shell line names, for refusal triage (T7454)', () => {
    const reachedOf = (payload: JsonRecord): readonly string[] | undefined => {
      const reply = passRecordGuardReply(hookEventOf(payload), HOME, HOST_ROUTES);
      return reply?.verdict?.kind === 'deny' ? reply.verdict.reached : undefined;
    };
    assert.deepEqual(reachedOf(call('Write', { file_path: RECORD })), [RECORD]);
    assert.deepEqual(reachedOf(shell('rm -rf .git/local-ci')), ['local-ci']);
  });
});

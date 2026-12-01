import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord, PermissionsAnswer } from '../../../plugin-api/index.ts';
import { codexPermissions } from './permissions.ts';

const permissions = codexPermissions({}, 'linux');
const { document } = permissions;

function valueOf<T>(answer: PermissionsAnswer<T>): T {
  assert.ok(answer.ok, answer.ok ? '' : answer.problem);
  return answer.value;
}

describe('codexPermissions document', () => {
  it('keeps teamrig.rules in the rules folder of Codex home, CODEX_HOME first, on each platform', () => {
    assert.equal(document.path('/people/one'), '/people/one/.codex/rules/teamrig.rules');
    assert.equal(codexPermissions({ CODEX_HOME: '/opt/codex' }, 'linux').document.path('/people/one'), '/opt/codex/rules/teamrig.rules');
    assert.equal(codexPermissions({ CODEX_HOME: '  ' }, 'linux').document.path('/people/one'), '/people/one/.codex/rules/teamrig.rules');
    assert.equal(codexPermissions({}, 'win32').document.path('C:\\people\\one'), 'C:\\people\\one\\.codex\\rules\\teamrig.rules');
    assert.equal(document.backupName, 'codex-rules');
    assert.equal(document.backupExtension, '.rules');
  });

  it('prints one prefix_rule line per rule, allow before forbidden, after a comment header', () => {
    const text = document.format({ allow: ['teamrig list', 'teamrig show'], deny: ['printenv'] });
    assert.deepEqual(text.split('\n').slice(1), [
      'prefix_rule(pattern = ["teamrig", "list"], decision = "allow")',
      'prefix_rule(pattern = ["teamrig", "show"], decision = "allow")',
      'prefix_rule(pattern = ["printenv"], decision = "forbidden")',
      '',
    ]);
    assert.ok(text.startsWith('# '));
  });

  it('reads back every record it writes, words with quotes, backslashes and spaces too', () => {
    const records: readonly JsonRecord[] = [
      { allow: [], deny: [] },
      { allow: ['teamrig list'], deny: [] },
      { allow: ['Bash(git status)', 'say "hi"', 'C:\\tools\\kit run', 'two  spaces'], deny: ['kubectl get secret', 'Get-ChildItem env:'] },
    ];
    for (const record of records) {
      assert.deepEqual(valueOf(document.parse(document.format(record))), record);
    }
  });

  it('reads blank and comment lines as nothing, and CRLF line ends as LF', () => {
    const text = '# a note\r\n\r\nprefix_rule(pattern = ["teamrig", "list"], decision = "allow")\r\n   \r\n';
    assert.deepEqual(valueOf(document.parse(text)), { allow: ['teamrig list'], deny: [] });
    assert.deepEqual(valueOf(document.parse('')), { allow: [], deny: [] });
  });

  it('refuses any line format would not print, naming its line number and never quoting it', () => {
    const foreign = [
      'prefix_rule(pattern = ["git"], decision = "prompt")',
      "prefix_rule(pattern = ['git'], decision = \"allow\")",
      'prefix_rule(pattern = ["git"],decision = "allow")',
      'prefix_rule(pattern = [], decision = "allow")',
      'prefix_rule(pattern = ["git", 1], decision = "allow")',
      'prefix_rule(pattern = ["git"], decision = "allow", justification = "token-abc")',
      'host_executable(name = "git", paths = ["/usr/bin/git"])',
    ];
    for (const line of foreign) {
      const answer = document.parse(`# header\n${line}\n`);
      assert.deepEqual(answer, { ok: false, problem: 'line 2 is not a prefix_rule line teamrig writes' }, line);
    }
  });
});

describe('codexPermissions rules', () => {
  it('reads the allow and forbidden rules, a malformed allow list as a problem, and no bypass', () => {
    assert.deepEqual(permissions.read({}), { allow: { ok: true, value: [] }, deny: [], bypass: undefined });
    assert.deepEqual(permissions.read({ allow: ['teamrig list'], deny: ['printenv', 3] }), { allow: { ok: true, value: ['teamrig list'] }, deny: ['printenv'], bypass: undefined });
    assert.deepEqual(permissions.read({ allow: [1] }).allow, { ok: false, problem: 'allow is not a list of texts' });
  });

  it('puts a new allow list in place and keeps the forbidden rules', () => {
    assert.deepEqual(valueOf(permissions.writeAllow({ allow: ['old'], deny: ['printenv'] }, ['teamrig list'])), { allow: ['teamrig list'], deny: ['printenv'] });
  });

  it('words one prefix rule per command prefix, and no trusted routes', () => {
    assert.deepEqual(permissions.prefixAllowRules('teamrig list'), ['teamrig list']);
    assert.equal(permissions.routes, undefined);
    assert.notEqual(permissions.allowSetting, permissions.denySetting);
  });

  it('gives command deny lines only, no bare env, and the PowerShell ones on Windows alone', () => {
    const linux = permissions.denyLines('linux');
    const windows = permissions.denyLines('win32');
    assert.ok(linux.includes('printenv'));
    assert.ok(!linux.includes('env') && !windows.includes('env'), 'a bare env prefix would refuse env NAME=value command');
    assert.ok(windows.includes('Get-ChildItem env:'));
    assert.ok(!linux.includes('Get-ChildItem env:'));
    assert.deepEqual(permissions.denyLines('darwin'), linux);
    for (const line of windows) {
      assert.ok(!/[()*~]/.test(line), `${line} is not a command prefix`);
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PermissionsAnswer } from '../../../plugin-api/index.ts';
import { forbiddenPrefixRules } from './rules-deny.ts';

function rulesOf(answer: PermissionsAnswer<readonly string[]>): readonly string[] {
  assert.ok(answer.ok, answer.ok ? '' : answer.problem);
  return answer.value;
}

describe('forbiddenPrefixRules', () => {
  it("reads a rule in Codex's default.rules spelling, with no spaces round the equals signs", () => {
    assert.deepEqual(rulesOf(forbiddenPrefixRules('prefix_rule(pattern=["printenv"], decision="forbidden")\n')), ['printenv']);
  });

  it("reads single quotes, a trailing comma, a rule over several lines, escapes, and teamrig's own spelling", () => {
    const text = [
      "prefix_rule(pattern = ['Get-ChildItem', 'env:'], decision = 'forbidden',)",
      'prefix_rule(',
      '    decision = "forbidden",',
      '    pattern = ["cat", "say \\"hi\\""],',
      ')',
      'prefix_rule(pattern = ["kubectl", "get", "secret"], decision = "forbidden")',
    ].join('\n');
    assert.deepEqual(rulesOf(forbiddenPrefixRules(text)), ['Get-ChildItem env:', 'cat say "hi"', 'kubectl get secret']);
  });

  it('passes over comments, allow and prompt rules, a rule with no decision (allow), and a pattern with alternatives', () => {
    const text = [
      '# prefix_rule(pattern = ["printenv"], decision = "forbidden")',
      'prefix_rule(pattern = ["ls"], decision = "allow")',
      'prefix_rule(pattern = ["git", "push"], decision = "prompt")',
      'prefix_rule(pattern = ["env"])',
      'prefix_rule(pattern = ["gh", ["auth", "secret"]], decision = "forbidden")  # two lines at once',
      'host_executable(name = "git", paths = ["/usr/bin/git"])',
    ].join('\n');
    assert.deepEqual(rulesOf(forbiddenPrefixRules(text)), []);
  });

  it('reads an empty file, or one of comments only, as no rule', () => {
    assert.deepEqual(rulesOf(forbiddenPrefixRules('')), []);
    assert.deepEqual(rulesOf(forbiddenPrefixRules('# nothing here\n')), []);
  });

  it('answers a string that never ends, or a call never closed, as a problem that never quotes the text', () => {
    const open = forbiddenPrefixRules('prefix_rule(pattern = ["sk-secret-value], decision = "forbidden")');
    assert.ok(!open.ok);
    assert.ok(!open.problem.includes('sk-secret-value'), open.problem);
    const unclosed = forbiddenPrefixRules('prefix_rule(pattern = ["printenv"], decision = "forbidden"');
    assert.ok(!unclosed.ok);
    assert.match(unclosed.problem, /never closed/);
  });
});

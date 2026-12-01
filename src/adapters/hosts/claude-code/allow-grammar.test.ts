import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { claudeAllowGrammar } from './allow-grammar.ts';

/** A value a rule can hold; no output may carry it. Joined, so no source line holds a URL the secret redactor catches. */
const HELD_VALUE = ['postgres://user:', 'hunter22', '@db.example.net'].join('');
const { normal, wide, covering, toolClass } = claudeAllowGrammar;

describe('claudeAllowGrammar.normal', () => {
  it('reads a trailing :* as a trailing space and *, and leaves every other rule as it is', () => {
    assert.equal(normal('Bash(git push:*)'), 'Bash(git push *)');
    for (const rule of ['Bash(git push *)', 'Bash(a:*b)', 'WebSearch', 'Bash(', 'Read(//c/x/**)']) {
      assert.equal(normal(rule), rule);
    }
  });

  it("drops one leading MSYS_NO_PATHCONV=1 from a shell rule, and no other assignment or tool's", () => {
    assert.equal(normal('Bash(MSYS_NO_PATHCONV=1 kubectl get:*)'), 'Bash(kubectl get *)');
    assert.equal(normal('PowerShell(MSYS_NO_PATHCONV=1 Get-Date)'), 'PowerShell(Get-Date)');
    for (const rule of ['Bash(MSYS_NO_PATHCONV=0 kubectl get *)', 'Bash(NODE_OPTIONS=1 kubectl get *)', 'Read(MSYS_NO_PATHCONV=1 x)']) {
      assert.equal(normal(rule), rule);
    }
    assert.equal(normal('Bash(MSYS_NO_PATHCONV=1 MSYS_NO_PATHCONV=1 x)'), 'Bash(MSYS_NO_PATHCONV=1 x)');
  });
});

describe('claudeAllowGrammar.wide', () => {
  it('holds for a bare tool, any * in the body, and a rule of no known shape', () => {
    for (const rule of ['Bash', 'WebFetch', 'Bash(node:*)', 'Bash(git push *)', 'Bash(rg * --files)', 'Read(//c/Users/me/**)', '(nothing)', 'Bash(open']) {
      assert.equal(wide(rule), true, rule);
    }
  });

  it('does not hold for an exact command or a domain', () => {
    for (const rule of ['Bash(git log)', 'WebFetch(domain:example.com)', `Bash(psql ${HELD_VALUE})`]) {
      assert.equal(wide(rule), false, rule);
    }
  });
});

describe('claudeAllowGrammar.covering', () => {
  it('names the prefix rule of an exact rule, and nothing for a bare tool or a rule already wide', () => {
    assert.deepEqual(covering('Bash(kubectl get)'), ['Bash(kubectl get *)']);
    for (const rule of ['WebSearch', 'Bash(kubectl get *)', '(nothing)']) {
      assert.deepEqual(covering(rule), [], rule);
    }
  });
});

describe('claudeAllowGrammar.toolClass', () => {
  it('names the tool for a named tool, mcp for an MCP tool, other or unreadable else, and never the body', () => {
    assert.equal(toolClass('Bash(git push:*)'), 'Bash');
    assert.equal(toolClass('mcp__server__tool'), 'mcp');
    assert.equal(toolClass('hunter22'), 'other');
    assert.equal(toolClass('(nothing)'), 'unreadable');
    assert.equal(toolClass(`${HELD_VALUE}(x)`), 'unreadable');
  });
});

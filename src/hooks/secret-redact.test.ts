import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ConfigLoad } from '../config/load.ts';
import { testConfig } from '../testing/config.ts';
import { hookEventOf } from '../testing/host.ts';
import type { HookEvent } from '../ports/host/index.ts';
import { redactableResultOf, redactedLine, rotationText, rotatorOf, withheldLine, withheldResultOf } from './secret-redact.ts';

const join = (...parts: string[]): string => parts.join('');
const TOKEN = join('gh', 'p_', 'a1'.repeat(18));

const bashResult = (stdout: string): { stdout: string; stderr: string; interrupted: boolean; isImage: boolean } => ({ stdout, stderr: '', interrupted: false, isImage: false });

const loaded = (roles: { lead: string; securityReviewer?: string }): ConfigLoad => ({ status: 'loaded', path: 'c.json', config: testConfig({ roles }), issues: [], warnings: [] });

describe('redactableResultOf', () => {
  it('gives the result of a Bash, PowerShell or Grep call, and of a Read of a text file, with its tool', () => {
    for (const tool_name of ['Bash', 'PowerShell', 'Grep']) {
      assert.deepEqual(redactableResultOf(hookEventOf({ tool_name, tool_response: bashResult(TOKEN) })), { tool: tool_name, response: bashResult(TOKEN) });
    }
    const text = { type: 'text', file: { filePath: 'a.txt', content: TOKEN } };
    assert.deepEqual(redactableResultOf(hookEventOf({ tool_name: 'Read', tool_response: text })), { tool: 'Read', response: text });
  });

  it('leaves a tool not probed, a Read of an image, a result that is no object and an event with no call alone', () => {
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'WebFetch', tool_response: { result: TOKEN } })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'Glob', tool_response: { filenames: [TOKEN] } })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'Read', tool_response: { type: 'image', file: { base64: TOKEN } } })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'Bash', tool_response: JSON.stringify(bashResult(TOKEN)) })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'Bash' })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_response: bashResult(TOKEN) })), undefined);
  });
});

describe('withheldResultOf', () => {
  /** A shell call's end whose host drops a blocked answer whole and takes no replacement, `answer` as it hands it on. */
  const withheldEvent = (answer: unknown): HookEvent => ({
    ...hookEventOf({ tool_name: 'Bash' }),
    call: { kind: 'other', name: 'Bash', input: {}, response: answer, withheldOnBlock: answer },
  });

  it('gives an answer a block withholds, a text one wrapped as its output', () => {
    assert.deepEqual(withheldResultOf(withheldEvent(TOKEN)), { tool: 'Bash', response: { output: TOKEN } });
    assert.deepEqual(withheldResultOf(withheldEvent(bashResult(TOKEN))), { tool: 'Bash', response: bashResult(TOKEN) });
    assert.deepEqual(withheldResultOf(withheldEvent([TOKEN])), { tool: 'Bash', response: { output: [TOKEN] } });
  });

  it("gives an MCP tool's withheld answer, whatever the tool's name (T6171)", () => {
    const answer = { content: [{ type: 'text', text: TOKEN }] };
    const mcp: HookEvent = { ...hookEventOf({ tool_name: 'mcp__docs__search' }), call: { kind: 'other', name: 'mcp__docs__search', input: {}, response: answer, withheldOnBlock: answer } };
    assert.deepEqual(withheldResultOf(mcp), { tool: 'mcp__docs__search', response: answer });
  });

  it('leaves a replaceable answer to redactableResultOf, and an answer a block leaves in place alone', () => {
    const replaceable = hookEventOf({ tool_name: 'Bash', tool_response: bashResult(TOKEN) });
    assert.notEqual(redactableResultOf(replaceable), undefined);
    const both: HookEvent = { ...replaceable, call: { kind: 'other', name: 'Bash', input: {}, replaceable: bashResult(TOKEN), withheldOnBlock: bashResult(TOKEN) } };
    assert.equal(withheldResultOf(both), undefined);
    assert.equal(withheldResultOf(replaceable), undefined);
    assert.equal(withheldResultOf(hookEventOf({ tool_name: 'WebFetch', tool_response: { result: TOKEN } })), undefined);
    assert.equal(withheldResultOf(hookEventOf({ tool_response: bashResult(TOKEN) })), undefined);
  });
});

describe('rotatorOf', () => {
  it("names the team's security reviewer, else its lead, else the lead in words when no config loaded", () => {
    assert.equal(rotatorOf(loaded({ lead: 'lead', securityReviewer: 'bravo' })), 'bravo');
    assert.equal(rotatorOf(loaded({ lead: 'alpha' })), 'alpha');
    assert.equal(rotatorOf({ status: 'missing', path: 'c.json' }), 'the lead');
    assert.equal(rotatorOf(undefined), 'the lead');
  });
});

describe('rotationText', () => {
  it('names each rotation task once when every kind has one', () => {
    assert.equal(rotationText('bravo', [{ kind: 'GitHub token', task: 'T7' }, { kind: 'AWS key', task: 'T8' }, { kind: 'npm token', task: 'T7' }]), 'bravo rotates it in T7, T8.');
  });

  it('asks the model to file the task when no kind has one, naming each problem once', () => {
    const failed = [{ kind: 'GitHub token', problem: 'the register is locked' }, { kind: 'AWS key', problem: 'the register is locked' }];
    assert.equal(rotationText('bravo', failed), 'ask bravo to rotate it with a register task (filing one failed: the register is locked).');
  });

  it('names the tasks filed and asks for the rest when only some kinds have one', () => {
    assert.equal(
      rotationText('app/security', [{ kind: 'GitHub token', task: 'app/T3' }, { kind: 'AWS key', problem: 'no route' }]),
      'app/security rotates it in app/T3; ask app/security to rotate the rest with a register task (filing one failed: no route).',
    );
  });
});

describe('redactedLine', () => {
  it('names each kind found and what becomes of it, never a value, and says when part of the result went unscanned', () => {
    const kinds = ['GitHub token', 'secret variable value'];
    const whole = redactedLine({ classes: kinds, rotate: kinds, cut: false }, 'bravo rotates it in T7.');
    assert.match(whole, /\(GitHub token, secret variable value\)/);
    assert.match(whole, /Treat it as leaked: bravo rotates it in T7\. Do not print it again\.$/);
    assert.match(redactedLine({ classes: ['GitHub token'], rotate: ['GitHub token'], cut: true }, 'bravo rotates it in T7.'), /past the scan's cap and was not checked\.$/);
  });

  it('says a kind no one issued needs no rotation and never calls it leaked (T4805)', () => {
    assert.equal(
      redactedLine({ classes: ['GitHub token'], rotate: [], cut: false }, ''),
      "teamrig: this result held a secret (GitHub token); it was redacted before you saw it. No one issued the GitHub token: it fails its issuer's check digits, so it needs no rotation. Do not print it again.",
    );
  });

  it('treats the kinds to rotate as leaked and names the rest as never issued (T4805)', () => {
    assert.equal(
      redactedLine({ classes: ['GitHub token', 'AWS key'], rotate: ['AWS key'], cut: false }, 'bravo rotates it in T7.'),
      "teamrig: this result held a secret (GitHub token, AWS key); it was redacted before you saw it. Treat it as leaked: bravo rotates it in T7. No one issued the GitHub token: it fails its issuer's check digits, so it needs no rotation. Do not print it again.",
    );
  });
});

describe('withheldLine', () => {
  it('says the whole result was withheld, names each kind and its rotation, never a value, and how to see the rest', () => {
    assert.equal(
      withheldLine({ classes: ['GitHub token', 'value of a secret variable'], rotate: ['GitHub token', 'value of a secret variable'] }, 'bravo rotates it in T7.'),
      'teamrig: this result held a secret (GitHub token, value of a secret variable); it was withheld whole before you saw it. Treat it as leaked: bravo rotates it in T7. Do not print it again. To see the rest of the result, run the step again so that its output leaves the secret out.',
    );
  });
});

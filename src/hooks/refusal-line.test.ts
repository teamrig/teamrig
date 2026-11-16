import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { holdBack } from './permission.ts';
import { LOGGED_COMMAND_CHARS } from './prompt-refuse.ts';
import { callShownOf, REFUSAL_REASON_CHARS, refusalLine, type RefusalFacts } from './refusal-line.ts';

/** Secret-shaped values are assembled at run time so none sits in the source for the scrub to flag. */
const join = (...parts: string[]): string => parts.join('');
const VALUE = join('Qx7mRt', '9wLp4Zn');
const SCANNER = new SecretScanner();

const FACTS: RefusalFacts = {
  refusal: { event: 'PreToolUse', reason: 'a push to main asks the human' },
  session: 'alpha',
  tasks: ['T12'],
  tool: 'Bash',
  call: 'git push origin main',
  lead: 'lead',
};

describe('refusal line', () => {
  it('names the session, its task, the call, the reason and what security does with it', () => {
    assert.equal(
      refusalLine(FACTS, SCANNER),
      'Hook refusal to triage: alpha (T12) had a Bash call refused at PreToolUse: git push origin main. ' +
        'Reason: a push to main asks the human. Judge it safe or a false flag; for a false flag, raise with lead ' +
        'whether the guard rule or the session guideline changes.',
    );
  });

  it('says when there is no session, no task, no call or no reason', () => {
    const line = refusalLine({ ...FACTS, session: undefined, tasks: [], tool: undefined, call: undefined, refusal: { event: 'PermissionRequest', reason: '' } }, SCANNER);
    assert.match(line, /^Hook refusal to triage: a tab with no team session \(no task in progress\) had a tool call refused at PermissionRequest\. Reason: none given\./);
  });

  it('lists every task in progress', () => {
    assert.match(refusalLine({ ...FACTS, tasks: ['T12', 'team/T7'] }, SCANNER), /alpha \(T12, team\/T7\)/);
  });

  it('masks a secret in the command and the reason before it goes', () => {
    const line = refusalLine({ ...FACTS, call: join('deploy --to', 'ken=', VALUE), refusal: { event: 'PreToolUse', reason: join('saw --to', 'ken=', VALUE) } }, SCANNER);
    assert.equal(line.includes(VALUE), false);
    assert.match(line, /deploy --token=\[redacted\]\. Reason: saw --token=\[redacted\]\./);
  });

  it('keeps one line and cuts a long command and reason', () => {
    const line = refusalLine({ ...FACTS, call: `echo\n${'a'.repeat(400)}`, refusal: { event: 'PreToolUse', reason: `why\r\n${'b'.repeat(400)}` } }, SCANNER);
    assert.equal(/[\r\n]/.test(line), false);
    assert.ok(line.includes(`echo ${'a'.repeat(LOGGED_COMMAND_CHARS - 5)}…`));
    assert.ok(line.includes(`why ${'b'.repeat(REFUSAL_REASON_CHARS - 4)}…`));
  });

  it("drops the note an ask turned refusal carries, keeping the guard's reason", () => {
    const reason = holdBack('ask', 'the package is not vetted.').permissionDecisionReason;
    assert.match(refusalLine({ ...FACTS, refusal: { event: 'PreToolUse', reason } }, SCANNER), /Reason: the package is not vetted\. Judge/);
  });

  it('shows the command of a shell call, else the path, pattern or URL a tool acts on', () => {
    assert.equal(callShownOf({ tool_input: { command: 'ls' } }), 'ls');
    assert.equal(callShownOf({ tool_input: { file_path: '/x/.env' } }), '/x/.env');
    assert.equal(callShownOf({ tool_input: { command: ' ', pattern: 'token' } }), 'token');
    assert.equal(callShownOf({ tool_input: { url: 'https://example.com' } }), 'https://example.com');
    assert.equal(callShownOf({ tool_input: {} }), undefined);
    assert.equal(callShownOf({}), undefined);
  });
});

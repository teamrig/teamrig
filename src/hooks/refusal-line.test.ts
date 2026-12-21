import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { INJECT_CAPS } from '../inbox/shown.ts';
import { shellCallOf } from '../testing/host.ts';
import { heldBack } from './permission.ts';
import { LOGGED_COMMAND_CHARS } from './prompt-refuse.ts';
import { callShownOf, REFUSAL_REACHED_CHARS, REFUSAL_REACHED_MAX, REFUSAL_REASON_CHARS, refusalLine, type RefusalFacts } from './refusal-line.ts';

/** Secret-shaped values are assembled at run time so none sits in the source for the scrub to flag. */
const join = (...parts: string[]): string => parts.join('');
const VALUE = join('Qx7mRt', '9wLp4Zn');
const SCANNER = new SecretScanner();

const FACTS: RefusalFacts = {
  refusal: { event: 'tool-start', reason: 'a push to main asks the human' },
  session: 'alpha',
  tasks: ['T12'],
  tool: 'Bash',
  call: 'git push origin main',
  lead: 'lead',
};

/** The file an edit names, with nothing written. */
const file = (path: string | undefined): { path: string | undefined; texts: readonly string[]; change: undefined } => ({ path, texts: [], change: undefined });

describe('refusal line', () => {
  it('names the session, its task, the call, the reason and what security does with it', () => {
    assert.equal(
      refusalLine(FACTS, SCANNER),
      'Hook refusal to triage: alpha (T12) had a Bash call refused before it ran: git push origin main. ' +
        'Reason: a push to main asks the human. Judge it safe or a false flag; for a false flag, raise with lead ' +
        'whether the guard rule or the session guideline changes.',
    );
  });

  it('says when there is no session, no task, no call or no reason', () => {
    const line = refusalLine({ ...FACTS, session: undefined, tasks: [], tool: undefined, call: undefined, refusal: { event: 'permission-prompt', reason: '' } }, SCANNER);
    assert.match(line, /^Hook refusal to triage: a tab with no team session \(no task in progress\) had a tool call refused at its permission prompt\. Reason: none given\./);
  });

  it('names up to three tasks in progress, then how many more', () => {
    const named = (...tasks: string[]): string | undefined => /alpha \((.*?)\)/.exec(refusalLine({ ...FACTS, tasks }, SCANNER))?.[1];
    assert.equal(named(), 'no task in progress');
    assert.equal(named('T12'), 'T12');
    assert.equal(named('T12', 'team/T7'), 'T12, team/T7');
    assert.equal(named('T12', 'team/T7', 'T3'), 'T12, team/T7, T3');
    assert.equal(named('T12', 'team/T7', 'T3', 'T4'), 'T12, team/T7, T3, +1 more');
  });

  it('keeps the call, the reason and the reached part inside the inbox cut, with 500 tasks', () => {
    const tasks = Array.from({ length: 500 }, (_, at) => `T${14_000 + at}`);
    const call = 'echo one two '.repeat(13).slice(0, 160).trimEnd().padEnd(160, 'x');
    const reason = 'the rule says no '.repeat(18).slice(0, 300).trimEnd().padEnd(300, 'x');
    const reached = Array.from({ length: REFUSAL_REACHED_MAX + 2 }, (_, at) => `/srv/data-${at}/`.padEnd(REFUSAL_REACHED_CHARS, 'y'));
    const line = refusalLine({ ...FACTS, tasks, call, refusal: { event: 'tool-start', reason, reached } }, SCANNER);
    assert.ok(line.length < INJECT_CAPS.maxChars, String(line.length));
    const shown = reached.slice(0, REFUSAL_REACHED_MAX).join(', ');
    assert.ok(line.includes(`alpha (T14000, T14001, T14002, +497 more) had a Bash call refused before it ran: ${call}. Reason: ${reason}. Reached: ${shown} and 2 more. Judge it`), line);
  });

  it('masks a secret in the command and the reason before it goes', () => {
    const line = refusalLine({ ...FACTS, call: join('deploy --to', 'ken=', VALUE), refusal: { event: 'tool-start', reason: join('saw --to', 'ken=', VALUE) } }, SCANNER);
    assert.equal(line.includes(VALUE), false);
    assert.match(line, /deploy --token=\[redacted\]\. Reason: saw --token=\[redacted\]\./);
  });

  it('keeps one line and cuts a long command and reason', () => {
    const line = refusalLine({ ...FACTS, call: `echo\n${'a'.repeat(400)}`, refusal: { event: 'tool-start', reason: `why\r\n${'b'.repeat(400)}` } }, SCANNER);
    assert.equal(/[\r\n]/.test(line), false);
    assert.ok(line.includes(`echo ${'a'.repeat(LOGGED_COMMAND_CHARS - 5)}…`));
    assert.ok(line.includes(`why ${'b'.repeat(REFUSAL_REASON_CHARS - 4)}…`));
  });

  it("drops the note an ask turned refusal carries, keeping the guard's reason", () => {
    const { verdict } = heldBack('ask', 'the package is not vetted.');
    assert.ok(verdict?.kind === 'deny');
    assert.match(refusalLine({ ...FACTS, refusal: { event: 'tool-start', reason: verdict.reason } }, SCANNER), /Reason: the package is not vetted\. Judge/);
  });

  it('adds Reached: with up to three distinct items, masked, one-line and cut, keeps trailing dots, and notes omitted items', () => {
    const secret = join('dir/--to', 'ken=', VALUE);
    const long = `path/${'x'.repeat(200)}`;
    const line = refusalLine(
      {
        ...FACTS,
        refusal: {
          event: 'tool-start',
          reason: 'install guard',
          reached: ['~/.teamrig/current.', secret, `line1\n${long}`, 'fourth-item', 'fifth-item', '~/.teamrig/current.'],
        },
      },
      SCANNER,
    );
    assert.equal(line.includes(VALUE), false);
    assert.equal(/[\r\n]/.test(line), false);
    assert.equal(line.includes('fourth-item'), false);
    assert.equal(REFUSAL_REACHED_MAX, 3);
    const expectedThird = `line1 ${long}`.slice(0, REFUSAL_REACHED_CHARS) + '…';
    assert.ok(line.includes(`Reason: install guard. Reached: ~/.teamrig/current., dir/--token=[redacted], ${expectedThird} and 2 more. Judge`), line);

    const exactThree = refusalLine(
      { ...FACTS, refusal: { event: 'tool-start', reason: 'install guard', reached: ['a', 'b', 'c', 'a'] } },
      SCANNER,
    );
    assert.ok(exactThree.includes('Reason: install guard. Reached: a, b, c. Judge'), exactThree);
  });

  it('omits Reached: when no reached item is present or all are blank', () => {
    const line = refusalLine({ ...FACTS, refusal: { event: 'tool-start', reason: 'no', reached: ['  ', ''] } }, SCANNER);
    assert.equal(line.includes('Reached:'), false);
  });
});

describe('callShownOf', () => {
  it("shows a shell call's command, none for a blank one", () => {
    assert.equal(callShownOf(shellCallOf('Bash', 'ls -la')), 'ls -la');
    assert.equal(callShownOf(shellCallOf('Bash', ' ')), undefined);
  });

  it('shows the path a read or a search takes, else the search glob', () => {
    assert.equal(callShownOf({ kind: 'read', name: 'Read', input: {}, path: '/x/.env' }), '/x/.env');
    assert.equal(callShownOf({ kind: 'search', name: 'Grep', input: {}, path: '/x', glob: '*.ts', showsContent: true, linesNamePaths: true }), '/x');
    assert.equal(callShownOf({ kind: 'search', name: 'Glob', input: {}, path: undefined, glob: '**/.env', showsContent: false, linesNamePaths: false }), '**/.env');
  });

  it('shows every file an edit names', () => {
    assert.equal(callShownOf({ kind: 'edit', name: 'apply_patch', input: {}, files: [file('a.ts'), file(undefined), file('b.ts')] }), 'a.ts, b.ts');
    assert.equal(callShownOf({ kind: 'edit', name: 'Write', input: {}, files: [file(undefined)] }), undefined);
  });

  it("shows a page's URL, a skill, a helper's type and a message's receiver, never its text", () => {
    assert.equal(callShownOf({ kind: 'web', name: 'WebFetch', input: {}, url: 'https://example.com' }), 'https://example.com');
    assert.equal(callShownOf({ kind: 'skill', name: 'Skill', input: {}, skill: 'deploy' }), 'deploy');
    assert.equal(callShownOf({ kind: 'helper', name: 'Agent', input: {}, type: 'general-purpose' }), 'general-purpose');
    assert.equal(callShownOf({ kind: 'message', name: 'SendMessage', input: {}, to: 'lead', text: 'a private word' }), 'lead');
  });

  it('shows nothing for a question, a schedule, a task list entry or an unknown tool', () => {
    assert.equal(callShownOf({ kind: 'ask', name: 'AskUserQuestion', input: {}, asks: 'question', question: 'Which?' }), undefined);
    for (const kind of ['schedule', 'task-input', 'other'] as const) {
      assert.equal(callShownOf({ kind, name: 'X', input: {} }), undefined, kind);
    }
  });
});

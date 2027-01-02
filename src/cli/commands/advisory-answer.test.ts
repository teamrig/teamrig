import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OpenAdvisory } from '../../issues/advisories.ts';
import { AnswerRecords, RESEND_AFTER_MS, type AnswerKey } from '../../issues/answer-record.ts';
import { outsideText } from '../../outside-text/outside-text.ts';
import { FakeAdvisories } from '../../testing/fake-advisories.ts';
import { FakeClock } from '../../testing/fake-clock.ts';
import { InlineMutex } from '../../testing/inline-mutex.ts';
import { MemoryFiles } from '../../testing/memory-files.ts';
import { postOf } from '../../testing/open-post-gate.ts';
import { testTask } from '../../testing/task.ts';
import { RefusedError } from '../runtime.ts';
import { answerCode, answerOn, answerText, codeRefusal, type AnswerRun } from './advisory-answer.ts';

const REPO = 'acme/web';
const TEXT = 'Thank you for the report.\nWe plan a fix.';
const OPEN: OpenAdvisory = {
  id: 'GHSA-aaaa-aaaa-aaaa',
  summary: outsideText('A report\u001b[2J'),
  state: 'triage',
  collaborators: { users: ['ann', 'rita'], teams: ['core'] },
  reporter: 'rita',
};
const CODE = answerCode(REPO, OPEN, TEXT);
const KEY: AnswerKey = { repo: REPO, id: OPEN.id, code: CODE };
const OTHER_CODE = 'b'.repeat(32);

/** One run over the host, its records in memory; it posts unless `preview`, its code approved unless an override refuses it. */
function answerRun(host: FakeAdvisories, { preview = false, ...overrides }: Partial<AnswerRun> & { readonly preview?: boolean } = {}) {
  const said: string[] = [];
  const clock = new FakeClock(1000);
  const records = new AnswerRecords({ files: new MemoryFiles(), mutex: new InlineMutex(), clock, path: 'team/state/advisory-answers.json' });
  const run: AnswerRun = {
    advisories: host,
    records,
    repo: REPO,
    id: OPEN.id,
    text: TEXT,
    post: postOf(TEXT),
    resend: false,
    now: () => clock.now(),
    say: (line) => said.push(line),
    ...(preview ? {} : { codeRefusal: () => undefined }),
    ...overrides,
  };
  return { run, said, records, clock };
}

function hostWithReport(): FakeAdvisories {
  return new FakeAdvisories().holds(REPO, OPEN);
}

function refusedWith(words: RegExp): (error: unknown) => boolean {
  return (error) => error instanceof RefusedError && words.test(error.message);
}

describe('github advisory answer: the text and its code (T8118)', () => {
  it('drops what an editor changes on its own: CRLF line ends and a blank end', () => {
    assert.equal(answerText('One\r\n\r\nTwo \r\n\n'), 'One\n\nTwo');
  });

  it('drops every byte order mark at the start, so the gate has none to drop from what was shown', () => {
    const mark = String.fromCodePoint(0xfeff);
    assert.equal(answerText(`${mark}${mark}${TEXT}`), TEXT);
  });

  it('gives 32 hex digits, the same whatever the case and order of the names', () => {
    assert.match(CODE, /^[0-9a-f]{32}$/u);
    const same: OpenAdvisory = { ...OPEN, reporter: 'Rita', collaborators: { users: ['RITA', 'Ann'], teams: ['Core'] } };
    assert.equal(answerCode('Acme/Web', same, TEXT), CODE);
  });

  it('changes with the text, the repository, the advisory, the reporter and each reader', () => {
    const { collaborators, reporter, ...rest } = OPEN;
    const codes = [
      CODE,
      answerCode(REPO, OPEN, `${TEXT}!`),
      answerCode('acme/api', OPEN, TEXT),
      answerCode(REPO, { ...OPEN, id: 'GHSA-bbbb-bbbb-bbbb' }, TEXT),
      answerCode(REPO, { ...OPEN, reporter: 'eve' }, TEXT),
      answerCode(REPO, { ...rest, collaborators }, TEXT),
      answerCode(REPO, { ...OPEN, collaborators: { ...collaborators, users: [...collaborators.users, 'eve'] } }, TEXT),
      answerCode(REPO, { ...OPEN, collaborators: { ...collaborators, teams: [] } }, TEXT),
      answerCode(REPO, { ...OPEN, collaborators: { users: [...collaborators.users, ...collaborators.teams], teams: [] } }, TEXT),
    ];
    assert.equal(reporter, 'rita');
    assert.equal(new Set(codes).size, codes.length);
  });
});

describe('github advisory answer: who may post a code (T8118)', () => {
  const act = `answer ${OPEN.id}`;
  const approvedWith = (note: string) => ({
    id: 'T9',
    task: testTask({
      id: 'T9',
      owner: 'gh',
      status: 'waiting',
      waits: [{ kind: 'approval', who: 'lead' }],
      answer: { verdict: 'approved', by: 'lead', at: '2030-01-07T11:00:00.000Z', note },
    }),
    caller: 'gh',
    approvers: ['lead'],
  });

  it('lets a code go on an approval naming it, and refuses one naming the advisory alone, --code given or not', () => {
    assert.equal(codeRefusal({ code: CODE, given: undefined, gate: approvedWith(`answer ${OPEN.id} ${CODE}`), act }), undefined);
    const gate = approvedWith(`answer ${OPEN.id}`);
    for (const given of [undefined, CODE]) {
      assert.equal(codeRefusal({ code: CODE, given, gate, act }), `the approval of T9 does not name ${CODE}: ask for an approval naming ${CODE}`);
    }
  });

  it('asks a caller with no leader for this very --code, case and blanks aside', () => {
    assert.match(codeRefusal({ code: CODE, given: undefined, gate: undefined, act }) ?? '', new RegExp(`^give --code ${CODE} once`, 'u'));
    assert.match(codeRefusal({ code: CODE, given: OTHER_CODE, gate: undefined, act }) ?? '', /^--code is not the code of this answer now/u);
    assert.equal(codeRefusal({ code: CODE, given: ` ${CODE.toUpperCase()} `, gate: undefined, act }), undefined);
  });

  it('refuses a wrong --code even beside an approval naming the right one', () => {
    assert.match(codeRefusal({ code: CODE, given: OTHER_CODE, gate: approvedWith(CODE), act }) ?? '', /^--code is not the code/u);
  });
});

describe('github advisory answer: one repository (T8118)', () => {
  it('previews the summary escaped, the readers, the text and the code, and posts and records nothing', async () => {
    const host = hostWithReport();
    const { run, said, records } = answerRun(host, { preview: true });
    assert.equal(await answerOn(run), 'previewed');
    assert.deepEqual(said, [
      'ANSWER acme/web GHSA-aaaa-aaaa-aaaa (triage): A report\\x1b[2J',
      "READERS besides the repository's maintainers: reporter rita; users ann, rita; teams core",
      `TEXT ${String(TEXT.length)} characters:`,
      '  | Thank you for the report.',
      '  | We plan a fix.',
      `CODE ${CODE}`,
    ]);
    assert.deepEqual(host.answers, []);
    assert.deepEqual(await records.of(REPO, OPEN.id), []);
  });

  it('posts the text once, the id matched case aside, and leaves it on a rerun', async () => {
    const host = hostWithReport();
    const { run, said, records } = answerRun(host, { id: OPEN.id.toLowerCase() });
    assert.equal(await answerOn(run), 'posted');
    assert.equal(said.at(-1), `POSTED acme/web ${OPEN.id}: comment 1, read back as approved`);
    assert.deepEqual(await records.of(REPO, OPEN.id), [{ ...KEY, state: 'posted', at: 1000, commentId: 1 }]);
    assert.equal(await answerOn(run), 'unchanged');
    assert.deepEqual(host.answers, [TEXT]);
  });

  it('says absent for an id not open there, and fails a failed read, posting nothing', async () => {
    const absent = answerRun(new FakeAdvisories());
    assert.equal(await answerOn(absent.run), 'absent');
    assert.deepEqual(absent.said, []);
    const unread = answerRun(new FakeAdvisories().failsRead('no token'));
    assert.equal(await answerOn(unread.run), 'failed');
    assert.deepEqual(unread.said, ['FAILED acme/web: no token']);
  });

  it('refuses a code that is not approved, checked on the fresh read, before it reads the thread', async () => {
    const host = hostWithReport().failsThread('never to be read');
    const asked: string[] = [];
    const { run, records } = answerRun(host, {
      codeRefusal: (code) => {
        asked.push(code);
        return 'not approved';
      },
    });
    await assert.rejects(answerOn(run), refusedWith(/^not approved; nothing was posted$/u));
    assert.deepEqual(asked, [CODE]);
    assert.deepEqual(host.answers, []);
    assert.deepEqual(await records.of(REPO, OPEN.id), []);
  });

  it('posts nothing when the thread holds the same text, whatever its line ends, and records it as posted', async () => {
    const host = hostWithReport().holdsComment(REPO, OPEN.id, { id: 41, body: outsideText(`${TEXT.replaceAll('\n', '\r\n')}\r\n`) });
    const { run, said, records } = answerRun(host);
    assert.equal(await answerOn(run), 'unchanged');
    assert.equal(said.at(-1), `UNCHANGED acme/web ${OPEN.id}: the thread already holds this answer as comment 41`);
    assert.deepEqual(host.answers, []);
    assert.deepEqual(await records.of(REPO, OPEN.id), [{ ...KEY, state: 'posted', at: 1000, commentId: 41 }]);
  });

  it('posts nothing for an answer recorded as posted, though the thread reads empty, in a preview too', async () => {
    const host = hostWithReport();
    const writing = answerRun(host);
    await writing.records.posted(KEY, 7);
    assert.equal(await answerOn(writing.run), 'unchanged');
    const preview = answerRun(host, { preview: true, records: writing.records });
    assert.equal(await answerOn(preview.run), 'unchanged');
    assert.equal(preview.said.at(-1), `UNCHANGED acme/web ${OPEN.id}: the thread already holds this answer as comment 7`);
    assert.deepEqual(host.answers, []);
  });

  it('fails a thread it cannot read, posting and recording nothing', async () => {
    const host = hostWithReport().failsThread('rate limited');
    const { run, said, records } = answerRun(host);
    assert.equal(await answerOn(run), 'failed');
    assert.equal(said.at(-1), `FAILED acme/web ${OPEN.id}: rate limited; nothing was posted`);
    assert.deepEqual(host.answers, []);
    assert.deepEqual(await records.of(REPO, OPEN.id), []);
  });

  it('takes a refused post off the record, so a later run may post it', async () => {
    const { run, said, records } = answerRun(hostWithReport().failsAnswer({ kind: 'refused', reason: 'no right to write' }));
    assert.equal(await answerOn(run), 'failed');
    assert.equal(said.at(-1), `FAILED acme/web ${OPEN.id}: no right to write; nothing was posted`);
    assert.deepEqual(await records.of(REPO, OPEN.id), []);
    assert.equal(await answerOn({ ...run, advisories: hostWithReport() }), 'posted');
  });

  it('keeps an unsure post as sending, and posts it again only with --resend, ten minutes on', async () => {
    const { run, said, records, clock } = answerRun(hostWithReport().failsAnswer({ kind: 'unsure', reason: 'cut off' }));
    assert.equal(await answerOn(run), 'failed');
    assert.match(said.at(-1) ?? '', /cut off; the answer may be in the thread: .* only if it is not there$/u);
    assert.deepEqual(await records.of(REPO, OPEN.id), [{ ...KEY, state: 'sending', at: 1000, resent: false }]);

    const host = hostWithReport();
    const later = { ...run, advisories: host };
    clock.advance(RESEND_AFTER_MS - 1);
    await assert.rejects(answerOn(later), refusedWith(/began to post this answer 9 min ago and its end is unknown/u));
    await assert.rejects(answerOn({ ...later, resend: true }), refusedWith(/--resend goes from 10 minutes after/u));
    assert.deepEqual(host.answers, []);
    clock.advance(1);
    assert.equal(await answerOn({ ...later, resend: true }), 'posted');
    assert.deepEqual(host.answers, [TEXT]);
  });

  it('finds an unsure post that did reach the thread, and does not resend it', async () => {
    const host = hostWithReport().holdsComment(REPO, OPEN.id, { id: 5, body: outsideText(TEXT) });
    const { run, records, clock } = answerRun(host, { resend: true });
    await records.start(KEY, false);
    clock.advance(RESEND_AFTER_MS);
    assert.equal(await answerOn(run), 'unchanged');
    assert.deepEqual(host.answers, []);
  });

  it('refuses --resend with no unfinished post of the answer', async () => {
    const host = hostWithReport();
    await assert.rejects(answerOn(answerRun(host, { resend: true }).run), refusedWith(/no unfinished post of this answer is on record/u));
    assert.deepEqual(host.answers, []);
  });

  it('warns of an unfinished post: another answer to the advisory by its code, this one in a preview', async () => {
    const { run, said, records } = answerRun(hostWithReport(), { preview: true });
    await records.start({ ...KEY, code: OTHER_CODE }, false);
    await records.start(KEY, false);
    assert.equal(await answerOn(run), 'previewed');
    const warnings = said.filter((line) => line.startsWith('WARN '));
    assert.equal(warnings.length, 2);
    assert.match(warnings[0] ?? '', new RegExp(`^WARN another answer to this advisory \\(code ${OTHER_CODE}\\) was begun 0 min ago`, 'u'));
    assert.match(warnings[1] ?? '', /^WARN an earlier run began to post this answer/u);
  });

  it('fails when the thread holds another text than the approved one, the post kept on record', async () => {
    const { run, said, records } = answerRun(hostWithReport().keepsAnswersAs((text) => text.slice(0, 5)));
    assert.equal(await answerOn(run), 'failed');
    assert.match(said.at(-1) ?? '', /posted as comment 1, but the thread holds another text than the one approved/u);
    assert.deepEqual(await records.of(REPO, OPEN.id), [{ ...KEY, state: 'posted', at: 1000, commentId: 1 }]);
  });

  it('fails when the posted comment cannot be read back, the post kept on record', async () => {
    /** A host that takes the answer and then cannot show it. */
    class UnreadableAnswer extends FakeAdvisories {
      override readAnswer(): Promise<{ readonly kind: 'failed'; readonly reason: string }> {
        return Promise.resolve({ kind: 'failed', reason: 'timed out' });
      }
    }
    const { run, said, records } = answerRun(new UnreadableAnswer().holds(REPO, OPEN));
    assert.equal(await answerOn(run), 'failed');
    assert.match(said.at(-1) ?? '', /posted as comment 1, but it could not be read back: timed out/u);
    assert.deepEqual((await records.of(REPO, OPEN.id)).map((answer) => answer.state), ['posted']);
  });
});

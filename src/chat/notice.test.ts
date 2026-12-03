import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { TimeZone } from '../core/zone.ts';
import { NOTICE_KIND_SPECS, NOTICE_KINDS, type NoticeKind } from './kind.ts';
import { buildNotice, digestBody, singleBody, type BuildDeps, type BuiltNotice, type NoticeInput } from './notice.ts';

/** #2473 slice 1: a notice from structured fields alone, its first line (rule 6) and the digest (rule 7). */
const ZONE = TimeZone.of('America/New_York');
assert.ok(ZONE !== undefined);
const DEPS: BuildDeps = { scanner: new SecretScanner(), hostNames: ['buildbox'], zone: ZONE, aliases: {} };
const AT = Date.parse('2026-11-30T22:05:00Z');
// Private-shape fixtures are assembled at runtime so this file never holds a literal the scrub would flag.
const LOG_PATH = ['', 'home', 'sam', 'x.log'].join('/');
const MAIL = ['sam', 'acme.io'].join('@');
const CORP_URL = ['https://ci', 'corp/x'].join('.');

function built(input: NoticeInput, id = 42, deps: BuildDeps = DEPS): BuiltNotice {
  const result = buildNotice(input, id, AT, deps);
  assert.equal(result.kind, 'built', JSON.stringify(result));
  return result.kind === 'built' ? result.notice : assert.fail();
}

const DECISION: NoticeInput = { kind: 'decision', team: 'shop', session: 'lead', task: 'T42', fields: { question: 'Ship the chat slice today?', due: '12-03' } };

describe('the first line (#2473 rule 6)', () => {
  it('reads team · session · T<id>, the time with its zone and N<n>, in bold', () => {
    const body = singleBody(built(DECISION), DEPS);
    assert.equal(body.text, 'shop · lead · T42 · 17:05 EST · N42\nDecision needed: Ship the chat slice today? · due 12-03');
    assert.deepEqual(body.marks, [{ kind: 'bold', start: 0, end: 'shop · lead · T42 · 17:05 EST · N42'.length }]);
  });

  it("shows a team's alias in place of its id, and no task for a notice about none", () => {
    const deps = { ...DEPS, aliases: { shop: 'Shop' } };
    const page = built({ kind: 'page', team: 'shop', session: 'alerts', fields: { source: 'github', hours: 24 } }, 7, deps);
    assert.equal(singleBody(page, deps).text, 'Shop · alerts · 17:05 EST · N7\nOutside failure: github · hours 24');
  });
});

describe('a notice carries its kind’s structured fields alone (#2473 C3)', () => {
  it('refuses any field outside its kind, for every kind and every other kind’s fields', () => {
    const every = [...new Set(NOTICE_KINDS.flatMap((kind) => NOTICE_KIND_SPECS[kind].fields.map((field) => field.name))), 'body', 'path', 'env'];
    for (const kind of NOTICE_KINDS) {
      const own = new Set(NOTICE_KIND_SPECS[kind].fields.map((field) => field.name));
      for (const name of every.filter((each) => !own.has(each))) {
        const result = buildNotice({ kind, team: 'shop', session: 'lead', fields: { [name]: 'x' } }, 1, AT, DEPS);
        assert.equal(result.kind, 'refused', `${kind} took ${name}`);
        assert.match(result.kind === 'refused' ? result.reason : '', /is no field of the kind/);
      }
    }
  });

  it('refuses a value of the wrong type, a bad task id or a bad team or session', () => {
    const cases: NoticeInput[] = [
      { kind: 'blocker', team: 'shop', session: 'lead', fields: { hours: -1 } },
      { kind: 'blocker', team: 'shop', session: 'lead', fields: { status: 'two words' } },
      { kind: 'blocker', team: 'shop', session: 'lead', fields: { title: 'x'.repeat(601) } },
      { kind: 'blocker', team: 'shop', session: 'lead', fields: { ref: 'http://github.com/a' } },
      { kind: 'blocker', team: 'shop', session: 'lead', task: '42', fields: {} },
      { kind: 'blocker', team: 'a b', session: 'lead', fields: {} },
    ];
    for (const input of cases) {
      assert.equal(buildNotice(input, 1, AT, DEPS).kind, 'refused', JSON.stringify(input));
    }
  });

  it('redacts free text, and refuses a notice whose text still fails the check, naming the shape only', () => {
    const notice = built({ kind: 'answer', team: 'shop', session: 'lead', task: 'T9', fields: { text: `logs in ${LOG_PATH}, ask ${MAIL} on buildbox` } });
    assert.equal(singleBody(notice, DEPS).text.split('\n')[1], 'Answer: logs in [path], ask [email] on [host]');
    // A scanner whose redaction misses what its check finds: the check after the redaction holds the notice.
    const leaky: SecretScanner = Object.assign(Object.create(new SecretScanner(['zebra'])) as SecretScanner, { redact: (text: string) => text });
    const refused = buildNotice({ kind: 'answer', team: 'shop', session: 'lead', fields: { text: 'the word zebra' } }, 1, AT, { ...DEPS, scanner: leaky });
    assert.equal(refused.kind, 'refused');
    assert.ok(refused.kind === 'refused' && !refused.reason.includes('zebra'));
  });

  it('refuses a secret or private shape in an id field or the first line, which go out unredacted, by the check on the whole message', () => {
    // Each fixture fits a short id and is assembled at runtime; none is a real credential or address.
    const token = ['gh', 'p_'].join('') + 'A1b2C3d4E5f6'.repeat(3);
    const keyId = ['AK', 'IA'].join('') + 'Z7Y6X5W4V3U2T1S0';
    const lan = ['10', '0', '0', '7'].join('.');
    const hostPort = `${lan}:5432`;
    const corp = ['ci', 'build', 'corp'].join('.');
    const idFields: readonly (readonly [NoticeKind, string])[] = [
      ['decision', 'due'],
      ['blocker', 'status'],
      ['page', 'source'],
      ['page', 'failure'],
      ['meeting', 'stage'],
      ['meeting', 'slot'],
    ];
    for (const [kind, field] of idFields) {
      for (const value of [token, keyId, lan, hostPort, corp, 'buildbox']) {
        const result = buildNotice({ kind, team: 'shop', session: 'lead', fields: { [field]: value } }, 1, AT, DEPS);
        assert.equal(result.kind, 'refused', `${kind}.${field} took a ${value.length}-character shape`);
        assert.match(result.kind === 'refused' ? result.reason : '', /its message holds /);
        assert.ok(result.kind === 'refused' && !result.reason.includes(value), 'the reason names the shape, never the value');
      }
      assert.equal(buildNotice({ kind, team: 'shop', session: 'lead', fields: { [field]: 'soon' } }, 1, AT, DEPS).kind, 'built', `${kind}.${field} clean`);
    }
    // The session and a team's alias sit on the first line as typed.
    assert.equal(buildNotice({ ...DECISION, session: 'buildbox' }, 1, AT, DEPS).kind, 'refused');
    assert.equal(buildNotice(DECISION, 1, AT, { ...DEPS, aliases: { shop: lan } }).kind, 'refused');
  });

  it('marks a link on its own text, and leaves out a link that fails the check', () => {
    const notice = built({ kind: 'blocker', team: 'shop', session: 'lead', task: 'T5', fields: { title: 'CI red', ref: 'https://github.com/a/b?token=x' } });
    const body = singleBody(notice, DEPS);
    const link = body.marks.find((mark) => mark.kind === 'link');
    assert.ok(link !== undefined);
    assert.equal(body.text.slice(link.start, link.end), 'https://github.com/a/b?token=redacted');
    assert.equal(link.target, 'https://github.com/a/b?token=redacted');
    const internal = built({ kind: 'blocker', team: 'shop', session: 'lead', fields: { title: 'CI red', ref: CORP_URL } });
    assert.equal(singleBody(internal, DEPS).text.split('\n')[1], 'Blocker: CI red');
  });
});

describe('a digest (#2473 rule 7)', () => {
  it('folds one sender’s notices into one message, each a list item led by its N and task', () => {
    const kinds: NoticeKind[] = ['decision', 'meeting'];
    const notices = [built(DECISION, 3), built({ kind: kinds[1] ?? 'meeting', team: 'shop', session: 'lead', fields: { stage: 'soon', slot: '18:00', cards: 4 } }, 4)];
    const body = digestBody(notices, AT, DEPS);
    assert.equal(body.text, ['shop · lead · 2 notices · 17:05 EST', 'N3 · T42 · Decision needed: Ship the chat slice today? · due 12-03', 'N4 · Meeting: soon · at 18:00 · cards 4'].join('\n'));
    assert.deepEqual(body.marks.map((mark) => [mark.kind, body.text.slice(mark.start, mark.end).split(' · ')[0]]), [['bold', 'shop'], ['list', 'N3'], ['list', 'N4']]);
  });

  it('sends one notice alone as itself, and moves a link mark with its item', () => {
    assert.deepEqual(digestBody([built(DECISION)], AT, DEPS), singleBody(built(DECISION), DEPS));
    const linked = built({ kind: 'answer', team: 'shop', session: 'lead', fields: { text: 'done', ref: 'https://github.com/x' } }, 5);
    const body = digestBody([built(DECISION, 3), linked], AT, DEPS);
    const link = body.marks.find((mark) => mark.kind === 'link');
    assert.ok(link !== undefined);
    assert.equal(body.text.slice(link.start, link.end), 'https://github.com/x');
  });

  it('counts marks in UTF-16 code units', () => {
    const notice = built({ kind: 'answer', team: 'shop', session: 'lead', fields: { text: 'ok 👍', ref: 'https://github.com/x' } });
    const body = singleBody(notice, DEPS);
    const link = body.marks.find((mark) => mark.kind === 'link');
    assert.ok(link !== undefined);
    assert.equal(body.text.slice(link.start, link.end), 'https://github.com/x');
  });
});

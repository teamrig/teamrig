import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { APP, CliHarness, TEAM } from '../testing/cli-harness.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeGh } from '../testing/fake-gh.ts';
import { EXIT } from './runtime.ts';

/**
 * What no command may post, one table run over every command that posts a text: the commands that post one kind of text
 * refuse the same texts, before any call to the host.
 */

const CONFIG: JsonRecord = {
  ...TEAM,
  sessions: ['lead', 'alpha', 'web-dev'],
  github: { repos: ['acme/web'] },
  publicText: { enabled: false, words: ['Bluefin Labs'], allow: [] },
};
const THREAD = 'acme/web#7';
const TEXT_FILE = 'text.md';
const CLEAN_FILE = 'clean.md';
const ROWS_FILE = 'rows.jsonl';

type Kind = 'comment' | 'issue';

/** A place a command posts a text from: its kind, and the command line that posts `text`, which TEXT_FILE holds too. */
interface Place {
  readonly what: string;
  readonly kind: Kind;
  readonly argv: (text: string) => readonly string[];
  /** The one row ROWS_FILE holds for `text`, for a command that moves the task T1. */
  readonly row?: (text: string) => JsonRecord;
  /** Whether the command only shows what it would post, so it calls no host for a text it takes. */
  readonly preview?: true;
}

const ADD = ['add', '--title', 'The task', '--description', 'What and why', '--priority', 'p2'];
const MIGRATE = ['issue', 'migrate', ROWS_FILE];

function migrateRow(wording: { readonly title: string } | { readonly body: string }): JsonRecord {
  return { id: 'T1', decision: 'issue', repo: 'acme/web', type: 'task', priority: 'p2', title: 'Login fails', body: 'We fixed the login page.', ...wording };
}

const PLACES: readonly Place[] = [
  { what: 'issue reply', kind: 'comment', argv: () => ['issue', 'reply', THREAD, '--body-file', TEXT_FILE] },
  { what: 'issue reply beside a --followup', kind: 'comment', argv: () => ['issue', 'reply', THREAD, '--body-file', TEXT_FILE, '--followup', 'The rest'] },
  { what: 'issue edit --comment', kind: 'comment', argv: () => ['issue', 'edit', THREAD, '--comment', '41', '--yes', '--body-file', TEXT_FILE] },
  { what: 'issue close --comment', kind: 'comment', argv: (text) => ['issue', 'close', THREAD, '--comment', text] },
  { what: 'issue reopen --comment', kind: 'comment', argv: (text) => ['issue', 'reopen', THREAD, '--comment', text] },
  { what: 'issue reply --followup', kind: 'issue', argv: (text) => ['issue', 'reply', THREAD, '--body-file', CLEAN_FILE, '--followup', text] },
  { what: 'issue reply --followup-body-file', kind: 'issue', argv: () => ['issue', 'reply', THREAD, '--body-file', CLEAN_FILE, '--followup', 'The rest', '--followup-body-file', TEXT_FILE] },
  { what: 'issue edit', kind: 'issue', argv: () => ['issue', 'edit', THREAD, '--body-file', TEXT_FILE] },
  { what: 'issue open --title', kind: 'issue', argv: (text) => ['issue', 'open', '--repo', 'acme/web', '--body-file', CLEAN_FILE, '--title', text] },
  { what: 'issue open --body-file', kind: 'issue', argv: () => ['issue', 'open', '--repo', 'acme/web', '--title', 'Login fails', '--body-file', TEXT_FILE] },
  { what: 'add --issue', kind: 'issue', argv: (text) => [...ADD, '--issue', text, '--issue-body', 'We fixed the login page.'] },
  { what: 'add --issue-body', kind: 'issue', argv: (text) => [...ADD, '--issue', 'Login fails', '--issue-body', text] },
  { what: 'add --issue --dry-run', kind: 'issue', argv: (text) => [...ADD, '--issue', text, '--issue-body', 'We fixed the login page.', '--dry-run'], preview: true },
  { what: "issue migrate, a row's title", kind: 'issue', argv: () => [...MIGRATE, '--yes'], row: (title) => migrateRow({ title }) },
  { what: "issue migrate, a row's body", kind: 'issue', argv: () => [...MIGRATE, '--yes'], row: (body) => migrateRow({ body }) },
  { what: "issue migrate's preview, a row's title", kind: 'issue', argv: () => MIGRATE, row: (title) => migrateRow({ title }), preview: true },
  { what: "issue migrate's preview, a row's body", kind: 'issue', argv: () => MIGRATE, row: (body) => migrateRow({ body }), preview: true },
];

/** A text, the kinds that refuse it, and what their refusal says. The shapes are built here, so the source holds none. */
const ROWS: readonly { readonly what: string; readonly text: string; readonly refusedBy: readonly Kind[]; readonly reason: RegExp }[] = [
  { what: 'a secret shape', text: `key ${['ghp', '_', 'a'.repeat(36)].join('')}`, refusedBy: ['comment', 'issue'], reason: /looks like it holds a secret/u },
  { what: 'an e-mail address', text: `Ask ${['jane', 'corp-mail.test'].join('@')}`, refusedBy: ['comment', 'issue'], reason: /holds private data \(e-mail address\)/u },
  { what: 'a task id', text: 'Fixed by T12', refusedBy: ['comment', 'issue'], reason: /names the task id T12/u },
  { what: 'a session', text: 'Ask web-dev', refusedBy: ['comment', 'issue'], reason: /names "web-dev", which only means something inside the team/u },
  { what: 'the split of sides', text: 'Tracked on our side', refusedBy: ['comment', 'issue'], reason: /names "our side", which only/u },
  { what: 'a role', text: 'It waits on the lead', refusedBy: ['comment'], reason: /names "the lead", which only/u },
  { what: "an owner's word", text: 'Seen at bluefin labs', refusedBy: ['comment', 'issue'], reason: /holds one of the owner's private words/u },
  { what: 'a character that is not drawn', text: `Fix${String.fromCodePoint(0x200b)}ed`, refusedBy: ['comment', 'issue'], reason: /holds characters that are not drawn/u },
];

/** What `place` prints for `text`, how it ended, and the calls it made to the host, for a team of `config`. */
async function posting(place: Place, text: string, config: JsonRecord = CONFIG): Promise<{ readonly code: number; readonly printed: string; readonly calls: number }> {
  const kit = new CliHarness(config);
  await kit.files.write(join(APP, TEXT_FILE), text);
  await kit.files.write(join(APP, CLEAN_FILE), 'We fixed the login page.');
  const env = { TEAMRIG_SESSION: 'lead' };
  if (place.row !== undefined) {
    const added = await kit.run(ADD, { env });
    assert.equal(added.code, EXIT.ok, [...added.stdout, ...added.stderr].join('\n'));
    await kit.files.write(join(APP, ROWS_FILE), JSON.stringify(place.row(text)));
  }
  const gh = new FakeGh();
  const credentials = new FakeCredentials().saves('teamrig-gh-acme', 'acme-issues-token');
  const result = await kit.run([...place.argv(text)], { env, gh, credentials });
  return { code: result.code, printed: [...result.stdout, ...result.stderr].join('\n'), calls: gh.ran.length };
}

/** A reply with a follow-up, whose body and comment each get a line of ours joined to the text a file holds. */
const JOINED: readonly { readonly place: Place; readonly subject: string; readonly pattern: string }[] = [
  {
    place: { what: 'issue reply --followup-body-file', kind: 'issue', argv: () => ['issue', 'reply', THREAD, '--body-file', CLEAN_FILE, '--followup', 'The rest', '--followup-body-file', TEXT_FILE] },
    subject: '--followup-body-file',
    pattern: 'left\\s+Split from',
  },
  {
    place: { what: 'issue reply beside a --followup', kind: 'comment', argv: () => ['issue', 'reply', THREAD, '--body-file', TEXT_FILE, '--followup', 'The rest'] },
    subject: '--body-file',
    pattern: 'left\\s+Follow-up:',
  },
];

describe('a text a command joins a line of ours to', () => {
  for (const { place, subject, pattern } of JOINED) {
    it(`${place.what} refuses what only the join makes, calling no host`, async () => {
      const { code, printed, calls } = await posting(place, 'What is left', { ...CONFIG, register: { secretPatterns: [pattern] } });
      assert.equal(code, EXIT.refused, printed);
      assert.match(printed, new RegExp(`^REFUSED ${subject} looks like it holds a secret`, 'mu'));
      assert.equal(calls, 0);
    });

    it(`${place.what} refuses a file of white space, which the join would hide`, async () => {
      const { code, printed, calls } = await posting(place, ' \n');
      assert.equal(code, EXIT.refused, printed);
      assert.match(printed, new RegExp(`^REFUSED ${subject} is empty`, 'mu'));
      assert.equal(calls, 0);
    });
  }
});

describe('a text a command posts', () => {
  for (const { what, text, refusedBy, reason } of ROWS) {
    for (const place of PLACES) {
      if (refusedBy.includes(place.kind)) {
        it(`${place.what} refuses ${what}, calling no host`, async () => {
          const { code, printed, calls } = await posting(place, text);
          assert.equal(code, EXIT.refused, printed);
          assert.match(printed, /^REFUSED /mu);
          assert.match(printed, reason);
          assert.equal(calls, 0);
        });
      } else {
        it(`${place.what} does not refuse ${what}`, async () => {
          const { code, printed, calls } = await posting(place, text);
          assert.doesNotMatch(printed, reason);
          if (place.preview === true) {
            assert.equal(code, EXIT.ok, printed);
          } else {
            assert.notEqual(calls, 0, printed);
          }
        });
      }
    }
  }
});

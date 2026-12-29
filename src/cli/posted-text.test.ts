import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { APP, CliHarness, TEAM } from '../testing/cli-harness.ts';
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

type Kind = 'comment' | 'issue';

/** A place a command posts a text from: its kind, and the command line that posts `text`, which TEXT_FILE holds too. */
interface Place {
  readonly what: string;
  readonly kind: Kind;
  readonly argv: (text: string) => readonly string[];
}

const PLACES: readonly Place[] = [
  { what: 'issue reply', kind: 'comment', argv: () => ['issue', 'reply', THREAD, '--body-file', TEXT_FILE] },
  { what: 'issue edit --comment', kind: 'comment', argv: () => ['issue', 'edit', THREAD, '--comment', '41', '--yes', '--body-file', TEXT_FILE] },
  { what: 'issue close --comment', kind: 'comment', argv: (text) => ['issue', 'close', THREAD, '--comment', text] },
  { what: 'issue reopen --comment', kind: 'comment', argv: (text) => ['issue', 'reopen', THREAD, '--comment', text] },
  { what: 'issue reply --followup', kind: 'issue', argv: (text) => ['issue', 'reply', THREAD, '--body-file', CLEAN_FILE, '--followup', text] },
  { what: 'issue reply --followup-body-file', kind: 'issue', argv: () => ['issue', 'reply', THREAD, '--body-file', CLEAN_FILE, '--followup', 'The rest', '--followup-body-file', TEXT_FILE] },
  { what: 'issue edit', kind: 'issue', argv: () => ['issue', 'edit', THREAD, '--body-file', TEXT_FILE] },
  { what: 'issue open --title', kind: 'issue', argv: (text) => ['issue', 'open', '--repo', 'acme/web', '--body-file', CLEAN_FILE, '--title', text] },
  { what: 'issue open --body-file', kind: 'issue', argv: () => ['issue', 'open', '--repo', 'acme/web', '--title', 'Login fails', '--body-file', TEXT_FILE] },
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

/** What `place` prints for `text`, how it ended, and the calls it made to the host. */
async function posting(place: Place, text: string): Promise<{ readonly code: number; readonly printed: string; readonly calls: number }> {
  const kit = new CliHarness(CONFIG);
  await kit.files.write(join(APP, TEXT_FILE), text);
  await kit.files.write(join(APP, CLEAN_FILE), 'We fixed the login page.');
  const gh = new FakeGh();
  const result = await kit.run([...place.argv(text)], { env: { TEAMRIG_SESSION: 'lead' }, gh });
  return { code: result.code, printed: [...result.stdout, ...result.stderr].join('\n'), calls: gh.ran.length };
}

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
          const { printed, calls } = await posting(place, text);
          assert.doesNotMatch(printed, reason);
          assert.notEqual(calls, 0, printed);
        });
      }
    }
  }
});

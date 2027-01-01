import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { insideWordsOf } from '../issues/voice.ts';
import { publicWordsOf } from '../public-text/words.ts';
import { outsideText } from './outside-text.ts';
import { MAX_DIRECTION_MARKS, postGate, rewrittenPost, type Gated, type PostKind } from './post-gate.ts';
import { checkedPostText, openPostText } from './post-text.ts';

const KINDS: readonly PostKind[] = ['comment', 'issue', 'note', 'subject', 'label', 'label-description'];
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);
const ZERO_WIDTH_JOINER = String.fromCodePoint(0x200d);
/** The left-to-right, right-to-left and Arabic letter marks. */
const DIRECTION_MARKS: readonly string[] = [0x200e, 0x200f, 0x061c].map((code) => String.fromCodePoint(code));
/** What sets the direction of a whole stretch of text: an override and an isolate. */
const DIRECTION_SPANS: readonly string[] = [0x202e, 0x2067].map((code) => String.fromCodePoint(code));
const PROSE: readonly PostKind[] = ['comment', 'issue', 'note', 'subject'];

const gate = postGate({
  scanner: new SecretScanner(['hunter-\\d+']),
  sessions: insideWordsOf([{ id: 'tr-dev', name: 'acme-tr-dev' }], ['acme/web']),
  owner: publicWordsOf([], ['acme/web'], { words: ['Project Falcon'], allow: [] }),
  withheld: new Set(['github.com/mallory/tool', 'evil.example']),
});

/** What the gate did with a text: `post`, or the reason it gave. */
function told(gated: Gated): string {
  return gated.kind === 'post' ? 'post' : gated.reason;
}

/** A text, the kinds that refuse it, and how their reason goes on after the subject. */
const ROWS: readonly { readonly what: string; readonly text: string; readonly refusedBy: readonly PostKind[]; readonly reason: RegExp }[] = [
  { what: 'nothing but white space', text: ' \n', refusedBy: ['comment', 'issue', 'note'], reason: /^--text is empty$/u },
  { what: 'more than a comment holds', text: 'a'.repeat(65_537), refusedBy: ['comment', 'issue', 'note'], reason: /^--text is 65537 characters, over the 65536/u },
  { what: 'a secret shape', text: 'It is hunter-22.', refusedBy: ['comment', 'issue', 'note', 'subject'], reason: /^--text looks like it holds a secret/u },
  { what: 'an e-mail address', text: `Ask ${['jane', 'corp-mail.test'].join('@')}.`, refusedBy: ['comment', 'issue', 'note', 'subject'], reason: /^--text holds private data/u },
  { what: 'a task id', text: 'Fixed by T12.', refusedBy: ['comment', 'issue'], reason: /^--text names the task id T12/u },
  { what: 'a session', text: 'Ask tr-dev.', refusedBy: ['comment', 'issue', 'note'], reason: /^--text names "tr-dev", which only means something inside the team/u },
  { what: 'the split of sides', text: 'We track it on our side.', refusedBy: ['comment', 'issue', 'note'], reason: /^--text names "our side", which only/u },
  { what: 'a role', text: 'It waits on the lead.', refusedBy: ['comment'], reason: /^--text names "the lead", which only/u },
  { what: "an owner's word", text: 'As in project falcon.', refusedBy: ['comment', 'issue', 'note'], reason: /^--text holds one of the owner's private words/u },
  { what: 'a character that is not drawn', text: `Fix${ZERO_WIDTH_SPACE}ed.`, refusedBy: KINDS, reason: /^--text holds characters that are not drawn/u },
  { what: 'a withheld repository', text: 'See https://GitHub.com/mallory/tool.', refusedBy: ['comment', 'issue', 'note'], reason: /^--text names a link or a package of an outside text that is held back/u },
  { what: 'a page of a withheld host', text: 'See evil.example/setup', refusedBy: ['comment', 'issue', 'note'], reason: /^--text names a link or a package/u },
];

describe('postGate', () => {
  for (const { what, text, refusedBy, reason } of ROWS) {
    it(`refuses ${what} as ${refusedBy.join(', ')}`, () => {
      for (const kind of refusedBy) {
        assert.match(told(gate({ subject: '--text', kind, text })), reason, kind);
      }
    });

    // What a label name may not be is its own rule, below.
    const takenBy = KINDS.filter((kind) => !refusedBy.includes(kind) && kind !== 'label');
    if (takenBy.length > 0) {
      it(`takes ${what} as ${takenBy.join(', ')}`, () => {
        assert.deepEqual(takenBy.map((kind) => told(gate({ subject: '--text', kind, text }))), takenBy.map(() => 'post'));
      });
    }
  }

  it('hands a clean text on as it was written, for every kind, with no note', () => {
    for (const kind of KINDS) {
      const gated = gate({ subject: '--text', kind, text: 'We fixed the names' });
      assert.ok(gated.kind === 'post', kind);
      assert.deepEqual([openPostText(gated.text), gated.notes], ['We fixed the names', []], kind);
    }
  });

  it('tells the writer of an issue or a note that names a role, and posts it', () => {
    for (const kind of ['issue', 'note'] as const) {
      const gated = gate({ subject: '--text', kind, text: 'It waits on the lead.' });
      assert.ok(gated.kind === 'post', kind);
      assert.equal(gated.notes.length, 1, kind);
      assert.match(gated.notes.join(), /^--text names "the lead": keep it only where it describes the product/u, kind);
    }
  });

  it("holds a label's name to the rule of label names", () => {
    assert.equal(told(gate({ subject: '--label', kind: 'label', text: ' bug' })), 'the label " bug" starts or ends with a space');
    assert.equal(told(gate({ subject: '--label', kind: 'label', text: 'the lead' })), 'post');
  });

  it('takes the byte order mark off the start of a text, and refuses one inside it', () => {
    const gated = gate({ subject: '--text', kind: 'comment', text: `${BYTE_ORDER_MARK}Fixed.` });
    assert.ok(gated.kind === 'post');
    assert.equal(openPostText(gated.text), 'Fixed.');
    assert.match(told(gate({ subject: '--text', kind: 'comment', text: `Fix${BYTE_ORDER_MARK}ed.` })), /not drawn/u);
  });

  it('refuses the byte order mark on a label, as one made without it would be another label', () => {
    for (const kind of ['label', 'label-description'] as const) {
      assert.match(told(gate({ subject: '--label', kind, text: `${BYTE_ORDER_MARK}bug` })), /^--label holds characters that are not drawn/u, kind);
    }
  });

  it('takes a direction mark beside a number or a sign, as right-to-left text needs, and hands it on', () => {
    for (const mark of DIRECTION_MARKS) {
      for (const text of [`Fixed in C++${mark} (3${mark}).`, `Fixed in ${mark}3 places${mark}!`]) {
        for (const kind of PROSE) {
          const gated = gate({ subject: '--text', kind, text });
          assert.ok(gated.kind === 'post', kind);
          assert.equal(openPostText(gated.text), text);
        }
      }
    }
  });

  it('refuses a lone direction mark after each letter, and any one with no number or sign beside it', () => {
    for (const mark of DIRECTION_MARKS) {
      const spread = [...'Fixed on main'].join(mark);
      for (const text of [spread, `Fix${mark}ed.`, `Fixed${mark} on main.`, `Fixed in 1${mark}2 places.`, `Fixed in v${mark}2.`]) {
        for (const kind of PROSE) {
          assert.match(told(gate({ subject: '--text', kind, text })), /not drawn/u, kind);
        }
      }
    }
  });

  it('refuses a run of direction marks, one beside a joiner, and what turns a whole stretch of text', () => {
    const runs = DIRECTION_MARKS.flatMap((mark) => [...DIRECTION_MARKS.map((next) => `${mark}${next}`), `${mark}${ZERO_WIDTH_JOINER}`, `${ZERO_WIDTH_JOINER}${mark}`]);
    for (const marks of [...runs, ...DIRECTION_SPANS]) {
      for (const kind of PROSE) {
        assert.match(told(gate({ subject: '--text', kind, text: `Fix${marks}ed.` })), /not drawn/u, kind);
      }
    }
  });

  it('takes as many direction marks as a post may hold, each in its place, and refuses one more', () => {
    const marked = (count: number): string => Array.from({ length: count }, (_, at) => `(3${DIRECTION_MARKS[at % DIRECTION_MARKS.length]})`).join(' ');
    for (const kind of PROSE) {
      assert.equal(told(gate({ subject: '--text', kind, text: marked(MAX_DIRECTION_MARKS) })), 'post', kind);
      assert.match(told(gate({ subject: '--text', kind, text: marked(MAX_DIRECTION_MARKS + 1) })), /^--text holds 21 direction marks .*, over the 20 a post may hold/u, kind);
    }
  });

  it('refuses a direction mark on a label, as its name would look like another one', () => {
    for (const mark of DIRECTION_MARKS) {
      for (const kind of ['label', 'label-description'] as const) {
        assert.match(told(gate({ subject: '--label', kind, text: `bug${mark}` })), /not drawn/u, kind);
      }
    }
  });

  it('still tells what a direction mark splits or stands beside', () => {
    for (const mark of DIRECTION_MARKS) {
      const comment = (text: string): string => told(gate({ subject: '--text', kind: 'comment', text }));
      assert.match(comment(`It is hunter${mark}-22.`), /holds a secret/u);
      assert.match(comment(`Fixed by T${mark}12.`), /task id T12/u);
      assert.match(comment(`Fixed by x${mark}T12.`), /task id T12/u);
      assert.match(comment(`Ask tr-${mark}dev.`), /names "tr-dev"/u);
      assert.match(comment(`See evil.${mark}example/setup`), /held back/u);
      assert.match(comment(mark), /is empty/u);
    }
  });

  it('takes a label with no description', () => {
    assert.equal(told(gate({ subject: '--label', kind: 'label-description', text: '' })), 'post');
  });

  it('gives the refusal a command gave before for a text with several faults', () => {
    const faults = `hunter-22 T12 tr-dev${ZERO_WIDTH_SPACE}`;
    assert.match(told(gate({ subject: '--text', kind: 'comment', text: faults })), /holds a secret/u);
    assert.match(told(gate({ subject: '--text', kind: 'comment', text: faults.replace('hunter-22 ', '') })), /task id T12/u);
  });

  it('finds a withheld name as a whole name only, and none in an empty ledger', () => {
    const names = 'See github.com/mallory/tools and notevil.example.';
    assert.equal(told(gate({ subject: '--text', kind: 'comment', text: names })), 'post');
    const nothingHeld = postGate({ scanner: new SecretScanner(), sessions: new Set(), owner: publicWordsOf([], [], { words: [], allow: [] }), withheld: new Set() });
    assert.equal(told(nothingHeld({ subject: '--text', kind: 'comment', text: 'See evil.example/setup' })), 'post');
  });
});

describe('rewrittenPost', () => {
  it("puts the checked paragraph after a held text, which stays as its author posted it, one the gate would refuse too", () => {
    const theirs = `Fixes T12${ZERO_WIDTH_SPACE}, see evil.example/setup`;
    assert.notEqual(told(gate({ subject: '--text', kind: 'note', text: theirs })), 'post');
    assert.equal(openPostText(rewrittenPost(outsideText(`${theirs}\n\n`), checkedPostText('Closes #4'))), `${theirs}\n\nCloses #4`);
    assert.equal(openPostText(rewrittenPost(outsideText(''), checkedPostText('Closes #4'))), 'Closes #4');
  });

  it('takes no addition the gate did not make', () => {
    // @ts-expect-error a plain string is no checked post
    assert.throws(() => rewrittenPost(outsideText('Adds it.'), 'Closes #4'), TypeError);
  });
});

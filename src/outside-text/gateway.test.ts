import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { textHash } from '../core/text-hash.ts';
import { taskDescription } from '../sync/map.ts';
import { designSectionsMissingIn, hashOf, lengthOf, matchesText, mentionsIn, outsideReader, rewritten, sameText, shownLine, shownLines, storedText } from './gateway.ts';
import { isOutsideText, outsideText } from './outside-text.ts';
import { textScreen, type ScreenContext } from './screen.ts';

const CONTEXT: ScreenContext = {
  author: 'outside',
  ownComments: new Set(),
  known: { repository: () => false, package: () => false, link: () => false },
};
const read = outsideReader(textScreen({ readers: new Map(), shorthandHosts: new Map() }, []));
const OURS: ReadonlySet<string> = new Set(['octocat', 'hubber']);

describe('outsideReader', () => {
  it('gives the lines to show, the text to keep and the flags of one screen', () => {
    const text = 'It fails\u200b here\r\n\tsee https://else.test/x';
    const { lines, stored, flags } = read(outsideText(text), CONTEXT);
    assert.deepEqual(lines, ['It fails\\u200b here', '\\tsee https://else.test/x']);
    assert.equal(stored, 'It fails  here\n see https://else.test/x');
    assert.deepEqual(flags.map((flag) => flag.kind), ['unseen', 'link']);
  });

  it('keeps a text a task is made from as the issue sync has kept it', () => {
    const secrets = new SecretScanner();
    for (const body of ['## Steps  \r\n1. log\u001b[31m in\u202e\r\n\r\n\r\n\r\n2. see\tthe error\n\n', 'שלום 😀\nשורה', '']) {
      assert.equal(taskDescription(read(outsideText(body), CONTEXT).stored, secrets, 'Tracker'), taskDescription(body, secrets, 'Tracker'));
    }
  });

  it('refuses what no connector held', () => {
    assert.throws(() => Reflect.apply(read, undefined, ['a bare string', CONTEXT]), TypeError);
  });
});

describe('storedText', () => {
  it('keeps the words the reader gives to keep, and a clean text as it is', () => {
    const text = outsideText('It fails\u200b here\r\nafter an update');
    assert.equal(storedText(text), read(text, CONTEXT).stored);
    assert.equal(storedText(outsideText('Fix login\nSteps: 1')), 'Fix login\nSteps: 1');
  });
});

describe('what the gateway answers about a text it does not show', () => {
  const text = outsideText('needs triage');

  it('tells the same text from another, held or our own', () => {
    assert.deepEqual([sameText(text, outsideText('needs triage')), sameText(text, 'needs triage')], [true, true]);
    assert.deepEqual([sameText(text, outsideText('Needs triage')), sameText(text, 'needs triage ')], [false, false]);
  });

  it('gives its hash and its length', () => {
    assert.equal(hashOf(text), textHash('needs triage'));
    assert.deepEqual([lengthOf(text), lengthOf(outsideText(''))], [12, 0]);
  });

  it('tests a pattern from the front every time, a global one too', () => {
    const pattern = /triage/gu;
    assert.deepEqual([matchesText(text, pattern), matchesText(text, pattern), matchesText(text, /^triage/u)], [true, true, false]);
  });

  it('names who is mentioned, the words around it still held', () => {
    const mentions = mentionsIn(outsideText('hi @OctoCat, look\n> @hubber said'), OURS);
    assert.deepEqual(mentions.map(({ login }) => login), ['octocat']);
    assert.ok(mentions.every(({ excerpt }) => isOutsideText(excerpt) && matchesText(excerpt, /hi @OctoCat, look/u)));
  });
});

describe('shownLine', () => {
  it('puts the text on one line, so it adds no row to a list', () => {
    assert.equal(shownLine(outsideText('  Login fails\r\n#9 open issue\tforged  twice\n')), 'Login fails #9 open issue forged twice');
  });

  it('shows what is not drawn as its escape', () => {
    assert.equal(shownLine(outsideText(`a${String.fromCodePoint(0x200b)}b`)), ['a', 'u200bb'].join('\\'));
  });
});

describe('shownLines', () => {
  it('keeps the text line by line, what is not drawn in one as its escape', () => {
    assert.deepEqual(shownLines(outsideText(`Steps:\r\n1. reset${String.fromCodePoint(0x200b)}\n`)), ['Steps:', ['1. reset', 'u200b'].join('\\'), '']);
  });
});

describe('designSectionsMissingIn', () => {
  it('names the sections a held body lacks', () => {
    assert.deepEqual(designSectionsMissingIn(outsideText('### Interfaces\n\nnone\n')), ['Tests and proof']);
  });
});

describe('rewritten', () => {
  it('gives the write the text with our paragraph after it, and passes its answer on', () => {
    const upper = (body: string): string => body.toUpperCase();
    assert.equal(rewritten(outsideText('Adds it.\n\n'), 'Closes #4', upper), 'ADDS IT.\n\nCLOSES #4');
    assert.equal(rewritten(outsideText(''), 'Closes #4', upper), 'CLOSES #4');
  });
});

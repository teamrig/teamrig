import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { withStampFooter } from '../core/stamp.ts';
import { taskDescription } from '../sync/map.ts';
import { asksQuestion, branchTaskIn, designSectionsMissingIn, matchesText, mentionsIn, outputReader, outsideReader, plainEnds, rewritten, saysAsOurs, shownLine, stampIn, storedText } from './gateway.ts';
import type { ScreenContext } from './flags.ts';
import { isOutsideText, outsideText } from './outside-text.ts';
import type { OfferSites } from './offers.ts';
import { rawScreen, textScreen } from './screen.ts';

const CONTEXT: ScreenContext = {
  author: 'outside',
  ownComments: () => new Set(),
  known: { repository: () => false, package: () => false, link: () => false },
};
const SITES: OfferSites = { readers: new Map(), shorthandHosts: new Map() };
const read = outsideReader(textScreen(SITES, []));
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

describe('outputReader', () => {
  const readOutput = outputReader({ text: textScreen(SITES, []), raw: rawScreen(SITES, []) });

  it('reads what a held output says, in the form its call asked for', () => {
    const output = outsideText('{"url":"https://else.test/x"}\n');
    const asText = readOutput(output, 'text', CONTEXT);
    assert.deepEqual(asText.lines, ['{"url":"https://else.test/x"}']);
    assert.deepEqual(asText.flags.map((flag) => flag.kind), ['link']);
    for (const form of ['json', 'raw'] as const) {
      assert.deepEqual(readOutput(output, form, CONTEXT), { lines: asText.lines, flags: [] }, form);
    }
  });

  it('refuses what no connector held', () => {
    assert.throws(() => Reflect.apply(readOutput, undefined, ['a bare string', 'text', CONTEXT]), TypeError);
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

  it('tests a pattern from the front every time, a global one too', () => {
    const pattern = /triage/gu;
    assert.deepEqual([matchesText(text, pattern), matchesText(text, pattern), matchesText(text, /^triage/u)], [true, true, false]);
  });

  it('names the task a branch is for, and none for a branch named for none', () => {
    assert.deepEqual(['feat/t12-parser', 'main'].map((branch) => branchTaskIn(outsideText(branch))), ['T12', undefined]);
  });

  it('says whether a text asks something, a quoted question aside', () => {
    assert.deepEqual(['Is it ready?', '> Is it ready?\n\nYes.'].map((asked) => asksQuestion(outsideText(asked))), [true, false]);
  });

  it('names the team a stamp gives, and none for a text with no stamp', () => {
    assert.deepEqual([withStampFooter('Done.', '1.0.0', 'web'), 'Done.'].map((posted) => stampIn(outsideText(posted))), [{ kind: 'stamped', team: 'web' }, { kind: 'none' }]);
  });

  it('names who is mentioned, the words around it still held', () => {
    const mentions = mentionsIn(outsideText('hi @OctoCat, look\n> @hubber said'), OURS);
    assert.deepEqual(mentions.map(({ login }) => login), ['octocat']);
    assert.ok(mentions.every(({ excerpt }) => isOutsideText(excerpt) && matchesText(excerpt, /hi @OctoCat, look/u)));
  });
});

describe('saysAsOurs', () => {
  it('takes a text for ours whatever its line ends and blank end, on either side', () => {
    for (const held of ['One\n\nTwo', 'One\r\n\r\nTwo\r\n', 'One\n\nTwo \n\n']) {
      assert.equal(saysAsOurs(outsideText(held), 'One\n\nTwo'), true, JSON.stringify(held));
      assert.equal(saysAsOurs(outsideText('One\n\nTwo'), held), true, JSON.stringify(held));
    }
  });

  it('tells another text from ours: other words, a blank start, a line more', () => {
    for (const held of ['One\n\nTwo!', ' One\n\nTwo', 'One\n\n\nTwo', 'one\n\nTwo', '']) {
      assert.equal(saysAsOurs(outsideText(held), 'One\n\nTwo'), false, JSON.stringify(held));
    }
  });

  it('keeps the blank ends of the lines within, which the host shows', () => {
    assert.equal(plainEnds('One  \r\nTwo \r\n\n'), 'One  \nTwo');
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

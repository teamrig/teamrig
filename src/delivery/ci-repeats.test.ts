import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CiRepeatsConfig } from '../config/types.ts';
import { ciRepeatIn, parseLocalWhy, type CiRepeat } from './ci-repeats.ts';
import { LOCAL_WHY_MAX_LENGTH, LOCAL_WHY_REASONS, type StepKind } from './process-request.ts';

const REPEATS: CiRepeatsConfig = { kinds: ['test', 'build'], scripts: ['check'] };
const TEST: CiRepeat = { by: 'kind', name: 'test' };
const CHECK: CiRepeat = { by: 'script', name: 'check' };

describe('ciRepeatIn (T8429)', () => {
  const cases: readonly (readonly [string, StepKind, readonly string[], CiRepeat | undefined])[] = [
    ['a kind the step was given', 'test', ['node', 'tools/mine.mjs'], TEST],
    ['a kind its words show, under another given kind', 'other', ['npm', 'test'], TEST],
    ['a script by its exact name', 'other', ['npm', '--prefix', 'app', 'run', 'check'], CHECK],
    ['a script whose name only begins the same', 'other', ['npm', 'run', 'check:docs'], undefined],
    ['a kind the repository does not name', 'lint', ['npx', 'eslint', '.'], undefined],
    ['a command that is no check', 'other', ['node', 'tools/report.mjs'], undefined],
    ['a shell line given as one word', 'other', ['cd /d C:/wt && npm run check'], CHECK],
    ['a later command of a shell line', 'other', ['npm ci; npm run docs | more & npm test'], TEST],
    ['a quoted program in a shell line', 'other', ['"C:/Program Files/nodejs/npm.cmd" run check'], CHECK],
    ['a separator inside quotes, which ends no command', 'other', ['echo "a && npm test"'], undefined],
    ['an apostrophe, which opens no quote', 'other', ["echo don't && npm run check"], CHECK],
    ['a push given another kind', 'test', ['git', '-C', 'C:/wt', 'push', 'origin', 'HEAD'], undefined],
    ['a push after a build in one shell line', 'other', ['npm run build && git push origin HEAD'], undefined],
    ['a push after a script the repository names', 'other', ['npm run check && git push'], undefined],
    ['a git command that is no push, before a check', 'other', ['git fetch origin && npm test'], TEST],
    ['no words', 'other', [], undefined],
  ];
  for (const [name, kind, words, expected] of cases) {
    it(`reads ${name}`, () => {
      assert.deepEqual(ciRepeatIn(REPEATS, kind, words), expected);
    });
  }

  for (const kind of ['push', 'merge', 'ship', 'deploy'] as const) {
    it(`never takes a ${kind} step for a repeat, whatever its words show`, () => {
      assert.equal(ciRepeatIn(REPEATS, kind, ['npm run check && npm test']), undefined);
    });
  }

  it('takes nothing for a repeat with both lists empty', () => {
    assert.equal(ciRepeatIn({ kinds: [], scripts: [] }, 'test', ['npm', 'test']), undefined);
  });
});

describe('parseLocalWhy (T8429)', () => {
  for (const reason of LOCAL_WHY_REASONS) {
    it(`reads ${reason} with its words, trimmed`, () => {
      assert.deepEqual(parseLocalWhy(`${reason}:  see run 12: lint  `), { reason, text: 'see run 12: lint' });
    });
  }

  it('takes a text of the longest length and none past it', () => {
    const longest = 'x'.repeat(LOCAL_WHY_MAX_LENGTH);
    assert.deepEqual([parseLocalWhy(`lead: ${longest}`)?.text, parseLocalWhy(`lead: ${longest}x`)], [longest, undefined]);
  });

  const refused: readonly (readonly [string, string])[] = [
    ['an unknown reason', 'quick: a look'],
    ['a reason with no colon', 'lead'],
    ['no reason', ': a look'],
    ['an empty text', 'lead:  '],
    ['a text of two lines', 'lead: one\ntwo'],
    ['a text with a terminal escape', `lead: one${String.fromCharCode(27)}[2J`],
    ['a text with a line separator', `lead: one${String.fromCharCode(0x2028)}two`],
  ];
  for (const [name, text] of refused) {
    it(`takes no ${name}`, () => {
      assert.equal(parseLocalWhy(text), undefined);
    });
  }
});

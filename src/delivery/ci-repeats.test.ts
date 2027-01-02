import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CiRepeatsConfig } from '../config/types.ts';
import { ciRepeatIn, type CiRepeat } from './ci-repeats.ts';
import type { StepKind } from './process-request.ts';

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

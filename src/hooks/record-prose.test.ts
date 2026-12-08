import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { recordLineWordsOf, recordProseOf, recordWordsOfLine } from './record-prose.ts';

const CONTEXT = { cwd: resolve('/', 'work', 'app'), home: resolve('/', 'u') };

/** The texts of the words the guards judge on `command`, or undefined when it is not a line of only record commands. */
function judged(command: string, dialect: ShellDialect = 'bash'): string[] | undefined {
  return recordLineWordsOf(runsOf(command, { ...CONTEXT, dialect }))?.map((word) => word.text);
}

/** The texts of the prose words of the line's first program, or undefined when it is no record command. */
function prose(command: string): string[] | undefined {
  const [run] = runsOf(command, { ...CONTEXT, dialect: 'bash' }).programs;
  assert.ok(run !== undefined);
  const words = recordProseOf(run);
  return words === undefined ? undefined : run.args.filter((word) => words.has(word)).map((word) => word.text);
}

describe('recordProseOf', () => {
  it('names the prose values of each record command', () => {
    assert.deepEqual(prose(`teamrig add --owner tr-guards --text 'read ~/.teamrig/config.json'`), ['read ~/.teamrig/config.json']);
    assert.deepEqual(prose(`teamrig set T1 --status done --note "git push origin main"`), ['git push origin main']);
    assert.deepEqual(prose(`teamrig inbox add --to teamrig --text 'npm install x'`), ['npm install x']);
    assert.deepEqual(prose(`teamrig update T1 --proof 'a' --why b`), ['a', 'b']);
  });

  it('takes no prose from a command that runs, reads or pushes', () => {
    assert.equal(prose(`teamrig queue --what 'x' -- npm test`), undefined);
    assert.equal(prose(`teamrig key add --note 'x'`), undefined);
    assert.equal(prose(`teamrig inbox read --text 'x'`), undefined);
  });

  it('takes no prose from a word only known when the line runs, a package runner or a file named teamrig', () => {
    assert.equal(prose(`teamrig add --text "$(git push)"`), undefined);
    assert.equal(prose(`teamrig add --text "$NOTE"`), undefined);
    assert.equal(prose(`./teamrig add --text 'x'`), undefined);
    assert.equal(prose(`npx teamrig add --text 'x'`), undefined);
  });

  it('reads a flag only as its own word, so a value equal to a flag name is still prose', () => {
    assert.deepEqual(prose(`teamrig add --text --note --owner x`), ['--note']);
  });
});

describe('recordLineWordsOf', () => {
  it('judges a line of record commands by its words without their prose', () => {
    assert.deepEqual(judged(`teamrig add --owner x --text 'edit ~/.teamrig/teams/a/config.json'`), ['teamrig', 'add', '--owner', 'x', '--text']);
    assert.deepEqual(judged(`teamrig set T1 --note 'a' && teamrig inbox add --to y --text 'b'`), [
      ...['teamrig', 'set', 'T1', '--note'],
      ...['teamrig', 'inbox', 'add', '--to', 'y', '--text'],
    ]);
  });

  it('keeps a redirection target among the judged words', () => {
    assert.deepEqual(judged(`teamrig add --text 'x' > ~/.teamrig/config.json`), ['teamrig', 'add', '--text', '~/.teamrig/config.json']);
  });

  it('judges any other line in full', () => {
    assert.equal(judged(`teamrig add --text 'x' && git push`), undefined);
    assert.equal(judged(`teamrig add --text 'x' | bash`), undefined);
    assert.equal(judged(`echo "$(teamrig add --text 'x')"`), undefined);
    assert.equal(judged(`X=1 teamrig add --text 'x'`), undefined);
    assert.equal(judged(`npx teamrig add --text 'x'`), undefined);
    assert.equal(judged(`bash -c "teamrig add --text 'x'"`), undefined);
    assert.equal(judged(''), undefined);
    assert.equal(judged(`teamrig add --text 'x' > "$OUT"`), undefined);
  });
});

describe('recordWordsOfLine', () => {
  it('joins the judged words of every reading, and reads no line that does not parse whole', () => {
    const context = { ...CONTEXT, dialect: 'bash' as const };
    assert.deepEqual(recordWordsOfLine([`teamrig set T1 --note 'a'`, `teamrig approve T2 --note 'b'`], context)?.map((word) => word.text), [
      ...['teamrig', 'set', 'T1', '--note'],
      ...['teamrig', 'approve', 'T2', '--note'],
    ]);
    assert.equal(recordWordsOfLine([`teamrig set T1 --note 'a'`, 'git push'], context), undefined);
    assert.equal(recordWordsOfLine([`teamrig add --text 'a`], context), undefined);
    assert.equal(recordWordsOfLine([], context), undefined);
  });
});

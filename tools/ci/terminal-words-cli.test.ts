import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';
import { baselineText, parseBaseline } from '../lib/count-baseline.ts';
import { BASELINE_FILE } from './terminal-words.ts';

const CLI = fileURLToPath(new URL('./terminal-words-cli.ts', import.meta.url));
const BASELINE = 'tools/ci/terminal-words.json';
const OPEN = 'src/open/pick.ts';
const UI = 'src/cli/commands/ui.ts';
const total = (words: number, files: number, of: number): string => `terminal-words: ${words} terminal words in ${files} of ${of} core files; a count may fall, never rise\n`;
const rise = (path: string, count: number, was: number): string =>
  `terminal-words: ${path} rose to ${count} from ${was}: ask the terminal port or the declared place, and let the adapter name the terminal\n`;

describe('terminal-words-cli', () => {
  let repo: TempRepo;
  const check = (args: readonly string[] = []): CliRun => repo.runOutside(CLI, [...args, '--root', repo.dir]);
  const baseline = (entries: readonly (readonly [string, number])[]): void => {
    repo.write(BASELINE, baselineText(BASELINE_FILE.comment, BASELINE_FILE.field, new Map(entries)));
  };
  const written = (): ReadonlyMap<string, number> => parseBaseline(JSON.parse(readFileSync(join(repo.dir, BASELINE), 'utf8')), BASELINE_FILE.field);
  /** Two core files naming terminals (2 and 1 words), one naming them only in comments, and files the check must skip. */
  const sources = (): void => {
    repo.write(OPEN, "const inside = env['TMUX'];\nconst program = 'konsole';\n");
    repo.write(UI, "// only Windows Terminal names windows\nexport const help = 'a new Windows Terminal window';\n");
    repo.write('src/core/neutral.ts', '/** tmux and iTerm2 both split. */\nexport const headless = true;\n');
    repo.write('src/adapters/terminals/tmux/port.ts', "export const program = 'tmux';\n");
    repo.write('src/composition/adapters.ts', "export const id = 'windows-terminal';\n");
    repo.write('src/open/pick.test.ts', "const program = 'tmux';\n");
  };
  beforeEach(() => {
    repo = new TempRepo('terminal-words');
  });
  afterEach(() => repo.remove());

  it('passes counts at their baseline, reading only the code of the core files and never the headless word', () => {
    sources();
    baseline([[OPEN, 2], [UI, 1]]);
    const result = check(['--list']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${UI}:2: windows terminal\n${OPEN}:1: tmux\n${OPEN}:2: konsole\n${total(3, 2, 3)}`);
  });

  it('fails a count above its baseline, and a file the baseline lacks', () => {
    sources();
    baseline([[OPEN, 1]]);
    const result = check();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, `${rise(UI, 1, 0)}${rise(OPEN, 2, 1)}${total(3, 2, 3)}`);
  });

  it('seeds the list on the first --write and refuses a new file after it', () => {
    sources();
    assert.equal(check(['--write']).status, 0);
    assert.deepEqual([...written()], [[UI, 1], [OPEN, 2]]);
    repo.write('src/core/new.ts', "export const program = 'iterm2';\n");
    const refused = check(['--write']);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stdout, /terminal-words: wrote nothing: a count never rises, and a file not listed may name no terminal\n/);
  });

  it('refuses an unknown option on stderr', () => {
    sources();
    const result = check(['--bogus']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unknown option --bogus/);
  });
});

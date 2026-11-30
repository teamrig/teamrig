import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';
import { baselineText, parseBaseline } from '../lib/count-baseline.ts';
import { BASELINE_FILE } from './host-words.ts';

const CLI = fileURLToPath(new URL('./host-words-cli.ts', import.meta.url));
const BASELINE = 'tools/ci/host-words.json';
const RULES = 'src/rules/places.ts';
const SETUP = 'src/setup/scan.ts';
const total = (words: number, files: number, of: number): string => `host-words: ${words} host words in ${files} of ${of} core files; a count may fall, never rise\n`;
const rise = (path: string, count: number, was: number): string => `host-words: ${path} rose to ${count} from ${was}: ask the host port, and let the adapter name the host\n`;

describe('host-words-cli', () => {
  let repo: TempRepo;
  const check = (args: readonly string[] = []): CliRun => repo.runOutside(CLI, [...args, '--root', repo.dir]);
  const baseline = (entries: readonly (readonly [string, number])[]): void => {
    repo.write(BASELINE, baselineText(BASELINE_FILE.comment, BASELINE_FILE.field, new Map(entries)));
  };
  const written = (): ReadonlyMap<string, number> => parseBaseline(JSON.parse(readFileSync(join(repo.dir, BASELINE), 'utf8')), BASELINE_FILE.field);
  /** Two core files naming hosts (2 and 1 words), one naming them only in comments, and files the check must skip. */
  const sources = (): void => {
    repo.write(RULES, "const file = 'CLAUDE.md';\nconst dir = '.codex';\n");
    repo.write(SETUP, "// Claude Code reads it\nexport const program = 'claude';\n");
    repo.write('src/core/neutral.ts', '/** Codex CLI and Claude Code both read it. */\nexport const x = 1;\n');
    repo.write('src/adapters/hosts/claude-code/paths.ts', "export const dir = '.claude';\n");
    repo.write('src/testing/fake.ts', "export const id = 'claude-code';\n");
    repo.write('src/rules/places.test.ts', "const file = 'CLAUDE.md';\n");
  };
  beforeEach(() => {
    repo = new TempRepo('host-words');
  });
  afterEach(() => repo.remove());

  it('passes counts at their baseline, reading only the code of the core files', () => {
    sources();
    baseline([[RULES, 2], [SETUP, 1]]);
    const result = check();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, total(3, 2, 3));
  });

  it('fails a count above its baseline, and a file the baseline lacks', () => {
    sources();
    baseline([[RULES, 1]]);
    const result = check();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, `${rise(RULES, 2, 1)}${rise(SETUP, 1, 0)}${total(3, 2, 3)}`);
  });

  it('passes a fall and a file that names no host now, naming --write for each', () => {
    sources();
    baseline([[RULES, 4], [SETUP, 1], ['src/old.ts', 3]]);
    const result = check();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.stdout,
      `host-words: ${RULES} fell to 2 from 4: run --write to lower its baseline\nhost-words: src/old.ts names no host now: run --write to drop its baseline\n${total(3, 2, 3)}`,
    );
  });

  it('lists each hit with --list', () => {
    sources();
    baseline([[RULES, 2], [SETUP, 1]]);
    const result = check(['--list']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `${RULES}:1: claude\n${RULES}:2: codex\n${SETUP}:2: claude\n${total(3, 2, 3)}`);
  });

  it('seeds the list on the first --write, lowers a fall after it, and refuses a rise or a new file', () => {
    sources();
    const seeded = check(['--write']);
    assert.equal(seeded.status, 0, seeded.stderr);
    assert.deepEqual([...written()], [[RULES, 2], [SETUP, 1]]);
    repo.write(SETUP, 'export const program = 1;\n');
    assert.equal(check(['--write']).status, 0);
    assert.deepEqual([...written()], [[RULES, 2]]);
    repo.write('src/core/new.ts', "export const home = '.claude';\n");
    const refused = check(['--write']);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stdout, /host-words: wrote nothing: a count never rises, and a file not listed may name no host\n/);
    assert.deepEqual([...written()], [[RULES, 2]]);
  });

  it('refuses --base with --write, and an unknown option', () => {
    sources();
    assert.match(check(['--base', 'HEAD', '--write']).stderr, /--base holds a check, --write records counts/);
    assert.match(check(['--bogus']).stderr, /unknown option --bogus/);
  });
});

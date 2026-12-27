import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDeclarations } from '../../src/composition/loader.ts';
import { fileCounts, wordHits } from '../ci/core-words.ts';
import { hostWords } from '../ci/host-words.ts';
import { baselineText, compareCounts, parseBaseline, readBaseline } from '../lib/count-baseline.ts';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';
import { BASELINE, BASELINE_FILE, countedPages, isCountedPage } from './doc-host-words.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI = fileURLToPath(new URL('./doc-host-words-cli.ts', import.meta.url));
const GUIDE = 'docs/guides/recover.md';
const total = (words: number, pages: number, of: number): string => `doc-host-words: ${words} host words in ${pages} of ${of} pages; a count may fall, never rise\n`;
const rise = (path: string, count: number, was: number): string =>
  `doc-host-words: ${path} rose to ${count} from ${was}: say the step for every AI CLI, and leave what differs per host to docs/parity.md\n`;

describe('doc-host-words', () => {
  it('counts the README and the pages of docs, the pages that weigh hosts by nature aside', () => {
    for (const path of ['README.md', 'docs/features.md', GUIDE]) assert.equal(isCountedPage(path), true, path);
    for (const path of ['docs/parity.md', 'docs/commands.md', 'docs/design/a-host.md', 'docs/proofs/a.md', 'docs/images/a.svg', 'CLAUDE.md', 'plugins/teamrig/README.md']) {
      assert.equal(isCountedPage(path), false, path);
    }
  });

  // CI runs this spec on a docs change and on a code change: it is what holds the baseline there.
  it('holds each page of this repo to its baseline: node tools/docs/doc-host-words-cli.ts --list names each word', async () => {
    const pages = countedPages(ROOT);
    assert.ok(pages.some(({ path }) => path === 'README.md') && pages.some(({ path }) => path === GUIDE), 'the README and the guides are read');
    const counts = fileCounts(wordHits(pages, hostWords(await readDeclarations())));
    assert.deepEqual(compareCounts(counts, readBaseline(join(ROOT, BASELINE), BASELINE_FILE.field)).rose, []);
  });
});

describe('doc-host-words-cli', () => {
  let repo: TempRepo;
  const check = (args: readonly string[] = []): CliRun => repo.runOutside(CLI, [...args, '--root', repo.dir]);
  const baseline = (entries: readonly (readonly [string, number])[]): void => {
    repo.write(BASELINE, baselineText(BASELINE_FILE.comment, BASELINE_FILE.field, new Map(entries)));
  };
  beforeEach(() => {
    repo = new TempRepo('doc-host-words');
    repo.write('README.md', '# A\n\nClaude Code or Codex CLI.\n');
    repo.write(GUIDE, 'Restart `claude`.\n');
    repo.write('docs/glossary.md', 'An AI CLI.\n');
    repo.write('docs/parity.md', 'Claude Code, Codex CLI\n');
  });
  afterEach(() => repo.remove());

  it('passes counts at their baseline and lists each word with --list', () => {
    baseline([['README.md', 2], [GUIDE, 1]]);
    const result = check(['--list']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `README.md:3: claude\nREADME.md:3: codex\n${GUIDE}:1: claude\n${total(3, 2, 3)}`);
  });

  it('fails a page above its baseline, and a page the baseline lacks', () => {
    baseline([['README.md', 1]]);
    const result = check();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, `${rise('README.md', 2, 1)}${rise(GUIDE, 1, 0)}${total(3, 2, 3)}`);
  });

  it('records a fall with --write and refuses a rise', () => {
    baseline([['README.md', 5], [GUIDE, 1]]);
    assert.equal(check(['--write']).status, 0);
    const written = (): ReadonlyMap<string, number> => parseBaseline(JSON.parse(readFileSync(join(repo.dir, BASELINE), 'utf8')), BASELINE_FILE.field);
    assert.deepEqual([...written()], [['README.md', 2], [GUIDE, 1]]);
    repo.write('docs/glossary.md', 'Codex.\n');
    const refused = check(['--write']);
    assert.equal(refused.status, 1, refused.stderr);
    assert.deepEqual([...written()], [['README.md', 2], [GUIDE, 1]]);
  });

  it('refuses an unknown option on stderr, counting nothing', () => {
    baseline([['README.md', 2], [GUIDE, 1]]);
    const result = check(['--bogus']);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /doc-host-words.*unknown option --bogus/);
  });
});

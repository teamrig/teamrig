import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeMergeGit, MAIN_CHECKOUT } from '../testing/fake-merge-git.ts';
import { describeStalePage, sweepDocLinks, type DocSweep } from './doc-sweep.ts';
import type { PageChange } from './git.ts';

const DAY_1: PageChange = { commit: 'c1', at: new Date('2026-01-01T10:00:00Z') };
const DAY_2: PageChange = { commit: 'c2', at: new Date('2026-02-02T10:00:00Z') };

function linkTo(globs: string): string {
  return `# Page\n\n<!-- describes: ${globs} -->\n`;
}

/** A repository whose `base` holds `pages`, each last changed as given. */
function gitWith(pages: Readonly<Record<string, readonly [string, PageChange]>>): FakeMergeGit {
  const git = new FakeMergeGit();
  for (const [path, [text]] of Object.entries(pages)) {
    git.files.set(`base:${path}`, text);
  }
  git.pagesChanged = new Map(Object.entries(pages).map(([path, [, change]]) => [path, change]));
  return git;
}

function sweep(git: FakeMergeGit): DocSweep {
  return sweepDocLinks({ dir: MAIN_CHECKOUT, ref: 'HEAD', testPatterns: ['\\.test\\.ts$'] }, git);
}

function linesOf(found: DocSweep): readonly string[] {
  assert.equal(found.kind, 'read');
  return found.kind === 'read' ? found.stale.flatMap(describeStalePage) : [];
}

describe('sweepDocLinks (T4875)', () => {
  it('lists the pages whose code changed after them, the page left longest first', () => {
    const git = gitWith({ 'a.md': [linkTo('src/a.ts'), DAY_2], 'b.md': [linkTo('src/b/**'), DAY_1], 'c.md': [linkTo('src/c.ts'), DAY_1] });
    git.diffs.set('c1..base', ['src/b/x.ts', 'src/a.ts']);
    git.diffs.set('c2..base', ['src/a.ts']);
    assert.deepEqual(linesOf(sweep(git)), ['2026-01-01 b.md:3 "Page" (src/b/x.ts)', '2026-02-02 a.md:3 "Page" (src/a.ts)']);
  });

  it('weighs no changed test file', () => {
    const git = gitWith({ 'a.md': [linkTo('src/**'), DAY_1] });
    git.diffs.set('c1..base', ['src/a.test.ts']);
    assert.deepEqual(linesOf(sweep(git)), []);
  });

  it('counts a page whose only link is an example in a fenced block with those that name no code', () => {
    const git = gitWith({ 'z.md': ['plain\n', DAY_1], 'b.md': ['```\n<!-- describes: src/a.ts -->\n```\n', DAY_1], 'a.md': [linkTo('src/a.ts'), DAY_1] });
    git.diffs.set('c1..base', []);
    assert.deepEqual(sweep(git), { kind: 'read', linked: 1, stale: [], unlinked: ['b.md', 'z.md'] });
  });

  it('reads what changed once for all the pages one commit changed last', () => {
    const git = gitWith({ 'a.md': [linkTo('src/a.ts'), DAY_1], 'b.md': [linkTo('src/a.ts'), DAY_1] });
    const asked: string[] = [];
    const found = sweepDocLinks(
      { dir: MAIN_CHECKOUT, ref: 'HEAD', testPatterns: [] },
      {
        pagesHolding: (dir, ref, text) => git.pagesHolding(dir, ref, text),
        filesAt: (dir, ref, paths) => git.filesAt(dir, ref, paths),
        pageChanges: () => git.pageChanges(),
        changedPaths: (_dir, base) => {
          asked.push(base);
          return ['src/a.ts'];
        },
      },
    );
    assert.equal(linesOf(found).length, 2);
    assert.deepEqual(asked, ['c1']);
  });

  it('says what git could not tell, never that all is current', () => {
    const pages = gitWith({ 'a.md': [linkTo('src/a.ts'), DAY_1] });
    pages.unreadable.add('base');
    assert.deepEqual(sweep(pages), { kind: 'unread', reason: 'could not read the Markdown pages at HEAD' });
    const log = gitWith({ 'a.md': [linkTo('src/a.ts'), DAY_1] });
    log.pagesChanged = undefined;
    assert.deepEqual(sweep(log), { kind: 'unread', reason: 'could not read when the pages at HEAD last changed' });
    const missing = gitWith({ 'a.md': [linkTo('src/a.ts'), DAY_1] });
    missing.pagesChanged = new Map();
    assert.deepEqual(sweep(missing), { kind: 'unread', reason: 'could not read when a.md last changed' });
    const diff = gitWith({ 'a.md': [linkTo('src/a.ts'), DAY_1] });
    diff.paths = undefined;
    assert.deepEqual(sweep(diff), { kind: 'unread', reason: 'could not read what changed since c1, where a.md last changed' });
  });
});

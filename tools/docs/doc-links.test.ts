import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { docLinksOf } from '../../src/merge/doc-links.ts';
import { reviewPathMatcher } from '../../src/push-guard/review-paths.ts';
import { TOOLS_REPO } from '../lib/repo-root.ts';

const PAGE = /^(?:README\.md|docs\/.+\.md)$/;
const TEST_FILE = /\.test\.ts$/;

/** What is wrong with the links of `pages`, by path and text: a link the gate can never fire on goes unnoticed. */
function brokenLinks(pages: ReadonlyMap<string, string>, files: readonly string[]): readonly string[] {
  // The gate weighs no changed test, so a glob that names only tests is as dead as one that names nothing.
  const code = files.filter((file) => !TEST_FILE.test(file));
  return [...pages].flatMap(([page, text]) =>
    docLinksOf(text).flatMap(({ line, heading, globs }) => [
      ...(heading === undefined ? [`${page}:${line} stands under no heading`] : []),
      ...(globs.length === 0 ? [`${page}:${line} names no file`] : []),
      ...globs.filter((glob) => !code.some(reviewPathMatcher(glob))).map((glob) => `${page}:${line} ${glob} matches no file`),
    ]),
  );
}

describe('brokenLinks', () => {
  const files = ['src/queue/line.ts', 'src/queue/old.test.ts'];
  const broken = (text: string): readonly string[] => brokenLinks(new Map([['docs/a.md', text]]), files);

  it('passes a link under a heading whose every glob matches a file', () => {
    assert.deepEqual(broken('# A\n\n<!-- describes: src/queue/**, src/queue/line.ts -->\n'), []);
  });

  it('names each glob that matches no file, or only a test', () => {
    assert.deepEqual(broken('# A\n\n<!-- describes: src/queue/line.ts, src/gone.ts, src/queue/old.test.ts -->\n'), [
      'docs/a.md:3 src/gone.ts matches no file',
      'docs/a.md:3 src/queue/old.test.ts matches no file',
    ]);
  });

  it('names a link above every heading, and one that names no file', () => {
    assert.deepEqual(broken('<!-- describes: src/queue/** -->\n\n# A\n\n<!-- describes: -->\n'), [
      'docs/a.md:1 stands under no heading',
      'docs/a.md:5 names no file',
    ]);
  });
});

describe('the links from the docs to the code', () => {
  it('stand under a heading and name files the repo holds', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: TOOLS_REPO, encoding: 'utf8' })
      .split('\0')
      .filter((file) => file !== '');
    const pages = new Map(files.filter((file) => PAGE.test(file)).map((file) => [file, readFileSync(join(TOOLS_REPO, file), 'utf8')]));
    assert.ok(
      [...pages.values()].some((text) => docLinksOf(text).length > 0),
      'no docs page names the code it describes, so this spec reads nothing',
    );
    const broken = brokenLinks(pages, files);
    assert.deepEqual(broken, [], `give each link the file's new path, or drop it:\n${broken.join('\n')}`);
  });
});

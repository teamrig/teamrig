import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CommitLog, CommitRange } from '../push-guard/commit-size.ts';
import { FakeMergeGit, WORKTREE } from '../testing/fake-merge-git.ts';
import { docLinkHold, docLinksOf, type DocLinkChange } from './doc-links.ts';

const CHANGE: DocLinkChange = { heldBy: 'delivery.repos.app.docLinksGate', top: WORKTREE, branch: 'feat', head: 'HEAD', onto: 'origin/main', testPatterns: ['\\.test\\.ts$'] };
const QUEUE_PAGE = '# Queue\n\n<!-- describes: src/queue/** -->\n\nSteps wait in line.\n';

/** A branch whose HEAD (`mine`) holds `pages` and changes `changed` against the merge base. */
function gitWith(changed: readonly string[] | undefined, pages: Readonly<Record<string, string>> = { 'docs/queue.md': QUEUE_PAGE }): FakeMergeGit {
  const git = new FakeMergeGit();
  git.paths = changed;
  for (const [path, text] of Object.entries(pages)) {
    git.files.set(`mine:${path}`, text);
  }
  return git;
}

class FakeLog implements CommitLog {
  readonly asked: string[] = [];
  readonly range: CommitRange;

  constructor(range: CommitRange) {
    this.range = range;
  }

  between(dir: string, base: string, tip: string): CommitRange {
    this.asked.push(`${dir} ${base}..${tip}`);
    return this.range;
  }
}

function logOf(...bodies: readonly string[]): FakeLog {
  return new FakeLog({ kind: 'listed', commits: bodies.map((body, at) => ({ sha: `c${at}`, subject: 'fix: a step', body, files: [] })) });
}

function hold(git: FakeMergeGit, log: CommitLog = logOf(''), change: DocLinkChange = CHANGE): string | undefined {
  return docLinkHold(change, { git, commitLog: log });
}

describe('docLinksOf', () => {
  it('reads each link with its line, the nearest heading above it and its globs', () => {
    const text = '<!-- describes: a.ts -->\n# Queue ##\n\n<!-- describes: src/queue/**, src/cli/queue.ts -->\ntext\n\n### C# steps\r\n<!--describes:b.ts-->\r\n';
    assert.deepEqual(docLinksOf(text), [
      { line: 1, heading: undefined, globs: ['a.ts'] },
      { line: 4, heading: 'Queue', globs: ['src/queue/**', 'src/cli/queue.ts'] },
      { line: 8, heading: 'C# steps', globs: ['b.ts'] },
    ]);
  });

  it('reads a link that spans lines, at the line it starts on, and drops empty globs', () => {
    assert.deepEqual(docLinksOf('# A\n<!-- describes:\n  src/a.ts,\n  src/b.ts,\n-->\n'), [{ line: 2, heading: 'A', globs: ['src/a.ts', 'src/b.ts'] }]);
  });

  it('reads no link in a sentence, in indented code, in another comment or left open', () => {
    assert.deepEqual(docLinksOf('Write `<!-- describes: a.ts -->` there.\n    <!-- describes: b.ts -->\n<!-- it describes: c.ts -->\n<!-- describes: d.ts\n'), []);
  });

  const fences: readonly { readonly name: string; readonly block: string }[] = [
    { name: 'backticks', block: '```md\n# No\n<!-- describes: no.ts -->\n```' },
    { name: 'tildes', block: '~~~\n# No\n<!-- describes: no.ts -->\n~~~' },
    { name: 'a longer fence round a shorter one', block: '````md\n```\n<!-- describes: no.ts -->\n```\n# No\n````' },
    { name: 'a fence of the other mark inside', block: '```\n~~~\n<!-- describes: no.ts -->\n# No\n```' },
  ];
  for (const { name, block } of fences) {
    it(`passes over links and headings in a fenced block (${name}) and reads on after it`, () => {
      const line = block.split('\n').length + 2;
      assert.deepEqual(docLinksOf(`# Yes\n${block}\n<!-- describes: yes.ts -->\n`), [{ line, heading: 'Yes', globs: ['yes.ts'] }]);
    });
  }

  it('takes inline code of three backticks at a line start for no fence, and an unclosed fence to the end of the page', () => {
    assert.deepEqual(docLinksOf('```a``` is code\n<!-- describes: a.ts -->\n```\n<!-- describes: b.ts -->\n'), [{ line: 2, heading: undefined, globs: ['a.ts'] }]);
  });
});

describe('docLinkHold', () => {
  it('refuses a branch that changes described code and not the page, naming the section, the code and both ways out', () => {
    const log = logOf('', 'Closes #1');
    assert.equal(
      hold(gitWith(['src/queue/line.ts', 'src/app.ts']), log),
      'feat changes code that these pages describe and leaves the pages as they were: docs/queue.md:3 "Queue" (src/queue/line.ts). ' +
        'Update each page on the branch, or, when they all still hold, say why in a commit message line "Docs-unchanged: <why>"; ' +
        'delivery.repos.app.docLinksGate holds a branch until its pages are current',
    );
    assert.deepEqual(log.asked, [`${WORKTREE} base..HEAD`]);
  });

  it('lets through a branch that changes the page too, code no page describes, or a repository with no links', () => {
    assert.equal(hold(gitWith(['src/queue/line.ts', 'docs/queue.md'])), undefined);
    assert.equal(hold(gitWith(['src/app.ts'])), undefined);
    assert.equal(hold(gitWith(['src/queue/line.ts'], { 'docs/queue.md': '# Queue\n' })), undefined);
    assert.equal(hold(gitWith([])), undefined);
  });

  it('still refuses when the branch changes another page than the one that describes the code', () => {
    assert.match(hold(gitWith(['src/queue/line.ts', 'docs/other.md'])) ?? '', /docs\/queue\.md:3/);
  });

  it('weighs no test file, by the patterns of the team', () => {
    const git = gitWith(['src/queue/line.test.ts']);
    assert.equal(hold(git), undefined);
    assert.match(hold(git, logOf(''), { ...CHANGE, testPatterns: [] }) ?? '', /src\/queue\/line\.test\.ts/);
  });

  it('lets through a branch when one of its commits says why the pages still hold, and not on an empty reason', () => {
    const git = gitWith(['src/queue/line.ts']);
    assert.equal(hold(git, logOf('', 'Text.\n\nDocs-unchanged: a rename inside the module')), undefined);
    assert.equal(hold(git, logOf('docs-unchanged: any case')), undefined);
    assert.match(hold(git, logOf('Docs-unchanged:  ')) ?? '', /leaves the pages as they were/);
  });

  it('names at most five sections and three paths of each, and counts the rest', () => {
    const page = Array.from({ length: 7 }, (_, at) => `## S${at}\n<!-- describes: src/queue/** -->\n`).join('');
    const reason = hold(gitWith(['a', 'b', 'c', 'd', 'e'].map((name) => `src/queue/${name}.ts`), { 'docs/queue.md': page })) ?? '';
    assert.match(reason, /docs\/queue\.md:2 "S0" \(src\/queue\/a\.ts, src\/queue\/b\.ts, src\/queue\/c\.ts and 2 more\);/);
    assert.match(reason, /"S4" \([^)]*\); and 2 more\. Update/);
    assert.doesNotMatch(reason, /"S5"/);
  });

  it('names a link with no heading by its line alone, and prints a control character and a long heading safely', () => {
    const pages = { 'docs/a.md': '<!-- describes: src/a.ts -->\n', 'docs/b.md': `# \u001b[31m${'x'.repeat(80)}\n<!-- describes: src/a.ts -->\n` };
    const reason = hold(gitWith(['src/a.ts'], pages)) ?? '';
    assert.match(reason, /docs\/a\.md:1 \(src\/a\.ts\); docs\/b\.md:2 "\\x1b\[31mx+…" \(src\/a\.ts\)/);
  });

  it('refuses, saying so, when git cannot tell what changed, which pages have links, or the commits', () => {
    const changed = 'could not read what feat changes against origin/main, so the doc links gate cannot clear it';
    assert.equal(hold(gitWith(undefined)), changed);
    const baseless = gitWith(['src/queue/line.ts']);
    baseless.mergeBaseIs = undefined;
    assert.equal(hold(baseless), changed);
    const unreadable = gitWith(['src/queue/line.ts']);
    unreadable.unreadable.add('mine');
    assert.equal(hold(unreadable), 'could not read the pages of feat that say which code they describe, so the doc links gate cannot clear it');
    assert.equal(
      hold(gitWith(['src/queue/line.ts']), new FakeLog({ kind: 'refused' })),
      'git cannot list the commits of feat, so the doc links gate cannot look for a Docs-unchanged line',
    );
    assert.match(hold(gitWith(['src/queue/line.ts']), new FakeLog({ kind: 'unanswered', reason: 'timed out' })) ?? '', /gave no answer listing the commits of feat \(timed out\)/);
  });
});

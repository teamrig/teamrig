import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { QUERY_TIMEOUT_MS } from '../core/git-run.ts';
import { batchReadLimitMs, catFileBatchOf, GIT_MERGE as git, gitVersionIn, ORIGIN, rebaseStopReason } from './git.ts';
import type { WorkCommit } from './work-commits.ts';

/** The bare origin's folder inside a repo's outside folder. */
const ORIGIN_FOLDER = 'origin.git';

/**
 * A repo on `main`, pushed to a bare origin beside it, with `origin/HEAD` set; built once per file, since its nine git
 * runs took most of each test's time on a loaded Windows host (T5032).
 */
let template: TempRepo | undefined;

before(() => {
  const repo = new TempRepo('merge-template').init();
  const origin = join(repo.outside, ORIGIN_FOLDER);
  repo.git('init', '-q', '--bare', '-b', 'main', origin);
  repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  commit(repo, 'app.txt', 'one\n', 'one');
  repo.git('remote', 'add', 'origin', origin);
  repo.git('push', '-q', '-u', 'origin', 'main');
  repo.git('remote', 'set-head', 'origin', 'main');
  template = repo;
});

after(() => {
  template?.remove();
});

/** A copy of the template repo of its own, its origin re-pointed at its own copy of the bare origin. */
function repoWithOrigin(prefix: string): { repo: TempRepo; origin: string } {
  assert.ok(template !== undefined, 'the template repo is built before any test');
  const repo = new TempRepo(prefix).copyFrom(template);
  const origin = join(repo.outside, ORIGIN_FOLDER);
  repo.git('remote', 'set-url', 'origin', origin);
  return { repo, origin };
}

/** Commits `content` at `path` on the checked-out branch; returns the new commit. */
function commit(repo: TempRepo, path: string, content: string, message: string): string {
  repo.write(path, content);
  repo.git('add', '--', path);
  repo.git('commit', '-qm', message);
  return repo.git('rev-parse', 'HEAD').trim();
}

/** Lands a commit on origin's main as another session would, from a branch the repo then drops; returns the commit. */
function landElsewhere(repo: TempRepo, path: string, content: string): string {
  const back = repo.git('symbolic-ref', '--short', 'HEAD').trim();
  repo.git('switch', '-q', '-c', 'elsewhere', 'origin/main');
  const sha = commit(repo, path, content, `elsewhere ${path}`);
  repo.git('push', '-q', 'origin', 'elsewhere:main');
  repo.git('switch', '-q', back);
  repo.git('branch', '-q', '-D', 'elsewhere');
  return sha;
}

function sameFolder(actual: string | undefined, expected: string): void {
  assert.equal(actual === undefined ? undefined : resolve(actual), resolve(expected));
}

describe('GIT_MERGE where a checkout is', () => {
  it('tells the main checkout from a linked worktree, and a branch from a detached HEAD', () => {
    const { repo } = repoWithOrigin('merge-where');
    const linked = join(repo.outside, 'feat');
    try {
      repo.git('worktree', 'add', '-q', '-b', 'feat', linked);
      const main = git.checkoutOf(repo.dir);
      sameFolder(main?.top, repo.dir);
      sameFolder(main?.mainCheckout, repo.dir);
      assert.equal(main?.branch, 'main');
      assert.equal(main?.linked, false);
      const worktree = git.checkoutOf(linked);
      sameFolder(worktree?.top, linked);
      sameFolder(worktree?.mainCheckout, repo.dir);
      assert.equal(worktree?.branch, 'feat');
      assert.equal(worktree?.linked, true);
      repo.git('switch', '-q', '--detach');
      assert.equal(git.checkoutOf(repo.dir)?.branch, undefined);
    } finally {
      repo.remove();
    }
  });

  it('lists changes, untracked files only when asked', () => {
    const { repo } = repoWithOrigin('merge-changes');
    try {
      assert.deepEqual(git.changes(repo.dir, true), []);
      repo.write('new.txt', 'new\n');
      assert.deepEqual(git.changes(repo.dir, true), ['?? new.txt']);
      assert.deepEqual(git.changes(repo.dir, false), []);
      repo.write('app.txt', 'two\n');
      assert.deepEqual(git.changes(repo.dir, false), [' M app.txt']);
    } finally {
      repo.remove();
    }
  });

  it("finds origin's default branch from origin/HEAD, else main or master", () => {
    const { repo } = repoWithOrigin('merge-default');
    try {
      repo.git('push', '-q', 'origin', 'main:trunk');
      repo.git('fetch', '-q', 'origin');
      repo.git('remote', 'set-head', 'origin', 'trunk');
      assert.equal(git.defaultBranch(repo.dir, ORIGIN), 'trunk');
      repo.git('remote', 'set-head', 'origin', '--delete');
      assert.equal(git.defaultBranch(repo.dir, ORIGIN), 'main');
      repo.git('update-ref', '-d', 'refs/remotes/origin/main');
      assert.equal(git.defaultBranch(repo.dir, ORIGIN), 'main');
      repo.git('update-ref', 'refs/remotes/origin/master', 'HEAD');
      assert.equal(git.defaultBranch(repo.dir, ORIGIN), 'master');
    } finally {
      repo.remove();
    }
  });
});

describe('GIT_MERGE reading the checkout a file is in (T3368)', () => {
  it('reads its top, repository, change, tracking, HEAD and main trees', () => {
    const { repo } = repoWithOrigin('merge-file-checkout');
    try {
      const read = git.fileCheckout(join(repo.dir, 'app.txt'));
      const repository = git.repositoryOf(repo.dir);
      assert.ok(read.ok && read.value !== undefined && repository.ok && repository.value !== undefined);
      const facts = read.value;
      sameFolder(facts.top, repo.dir);
      sameFolder(facts.commonDir, repository.value);
      assert.deepEqual([facts.clean, facts.tracked, facts.head, facts.mainRef], [true, true, repo.git('rev-parse', 'HEAD').trim(), 'origin/main']);
      assert.equal(facts.headTree, facts.mainTree);
      repo.write('extra.txt', 'new');
      const extra = git.fileCheckout(join(repo.dir, 'extra.txt'));
      assert.deepEqual(extra.ok ? [extra.value?.clean, extra.value?.tracked] : extra.reason, [false, false]);
    } finally {
      repo.remove();
    }
  });

  it('names the read git did not answer, never reading it as no checkout', () => {
    const { repo } = repoWithOrigin('merge-file-unanswered');
    try {
      const read = git.fileCheckout(join(repo.outside, 'gone', 'ship.ts'));
      assert.match(read.ok ? 'answered' : read.reason, /^git rev-parse --path-format=absolute --show-toplevel --git-common-dir in .+ did not answer: /);
      const repository = git.repositoryOf(join(repo.outside, 'gone'));
      assert.match(repository.ok ? 'answered' : repository.reason, /did not answer/);
    } finally {
      repo.remove();
    }
  });
});

describe('GIT_MERGE reading the ssh command', () => {
  it("reads core.sshCommand from git's config, and no longer once it is unset", () => {
    const { repo } = repoWithOrigin('merge-ssh');
    try {
      repo.git('config', 'core.sshCommand', 'ssh -i deploy_key');
      assert.equal(git.sshCommand(repo.dir), 'ssh -i deploy_key');
      repo.git('config', '--unset', 'core.sshCommand');
      assert.notEqual(git.sshCommand(repo.dir), 'ssh -i deploy_key');
    } finally {
      repo.remove();
    }
  });
});

describe('GIT_MERGE reading the git version (#1472)', () => {
  it('reads the version number git version names, without the text around it', () => {
    const { repo } = repoWithOrigin('merge-version');
    try {
      assert.match(git.gitVersion(repo.dir) ?? '', /^\d+\.\d+(\.\d+)*$/);
    } finally {
      repo.remove();
    }
  });

  it('gitVersionIn asks the folder at each read, not when built', async () => {
    const asked: string[] = [];
    let folder = '/first';
    const fakeGit = {
      gitVersion(dir: string): string {
        asked.push(dir);
        return '2.43.0';
      },
    };
    const read = gitVersionIn(fakeGit, { cwd: () => folder });
    assert.deepEqual(asked, []);
    folder = '/second';
    assert.equal(await read(), '2.43.0');
    assert.deepEqual(asked, ['/second']);
  });
});

describe('GIT_MERGE reading origin and a range', () => {
  it("reads origin's branch from origin itself, and the local copy only after a fetch", () => {
    const { repo } = repoWithOrigin('merge-remote');
    try {
      const before = repo.git('rev-parse', 'HEAD').trim();
      const landed = landElsewhere(repo, 'other.txt', 'other\n');
      repo.git('update-ref', 'refs/remotes/origin/main', before);
      assert.equal(git.remoteHead(repo.dir, ORIGIN, 'main'), landed);
      assert.equal(git.remoteHead(repo.dir, ORIGIN, 'none'), undefined);
      assert.equal(git.sha(repo.dir, 'origin/main'), before);
      assert.deepEqual(git.fetch(repo.dir, ORIGIN), { ok: true });
      assert.equal(git.sha(repo.dir, 'origin/main'), landed);
      assert.equal(git.sha(repo.dir, 'no-such-ref'), undefined);
    } finally {
      repo.remove();
    }
  });

  it('reads, fetches and follows a remote beside origin, such as the project a fork was made from', () => {
    const { repo } = repoWithOrigin('merge-upstream');
    try {
      const upstream = join(repo.outside, 'upstream.git');
      repo.git('init', '-q', '--bare', '-b', 'trunk', upstream);
      repo.git('remote', 'add', 'upstream', upstream);
      repo.git('switch', '-q', '-c', 'up');
      const landed = commit(repo, 'up.txt', 'up\n', 'up');
      repo.git('push', '-q', 'upstream', 'up:trunk');
      repo.git('switch', '-q', 'main');
      repo.git('branch', '-q', '-D', 'up');
      assert.equal(git.remoteHead(repo.dir, 'upstream', 'trunk'), landed);
      assert.equal(git.remoteHead(repo.dir, ORIGIN, 'trunk'), undefined);
      assert.deepEqual(git.fetch(repo.dir, 'upstream'), { ok: true });
      assert.equal(git.fetch(repo.dir, 'none').ok, false);
      repo.git('remote', 'set-head', 'upstream', 'trunk');
      assert.equal(git.defaultBranch(repo.dir, 'upstream'), 'trunk');
      assert.equal(git.defaultBranch(repo.dir, ORIGIN), 'main');
      assert.equal(git.sha(repo.dir, 'upstream/trunk'), landed);
      assert.deepEqual(git.updateLocalBranch(repo.dir, 'upstream', 'trunk'), { kind: 'updated' });
      assert.equal(git.sha(repo.dir, 'refs/heads/trunk'), landed);
    } finally {
      repo.remove();
    }
  });

  it("reads a range's work commits with patch ids a rebase keeps and any change to their lines moves (T5900)", () => {
    const { repo } = repoWithOrigin('merge-work');
    const numbered = (first: string): string => `${first}${Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join('')}`;
    try {
      landElsewhere(repo, 'list.txt', numbered(''));
      repo.git('fetch', '-q', 'origin');
      repo.git('switch', '-q', '-c', 'feat', 'origin/main');
      const edit = commit(repo, 'list.txt', numbered('').replace('line 11\n', 'line eleven\n'), 'edit');
      const before = git.workCommits(repo.dir, 'origin/main', 'HEAD');
      assert.deepEqual(before?.map(({ sha, subject, merge }) => ({ sha, subject, merge })), [{ sha: edit, subject: 'edit', merge: false }]);

      landElsewhere(repo, 'list.txt', numbered('line 0\n'));
      repo.git('fetch', '-q', 'origin');
      repo.git('rebase', '-q', 'origin/main');
      const after = git.workCommits(repo.dir, 'origin/main', 'HEAD');
      assert.notEqual(after?.[0]?.sha, edit, 'the rebase made a new commit');
      assert.equal(after?.[0]?.patch, before?.[0]?.patch, 'over a line it moved and a blob it changed, the patch id stays');

      repo.write('list.txt', numbered('line 0\n').replace('line 11\n', '  line eleven\n'));
      repo.git('commit', '-q', '-a', '--amend', '--no-edit');
      assert.notEqual(git.workCommits(repo.dir, 'origin/main', 'HEAD')?.[0]?.patch, after?.[0]?.patch, 'an indent alone moves it');
      assert.equal(git.workCommits(repo.dir, 'no-such-ref', 'HEAD'), undefined);
    } finally {
      repo.remove();
    }
  });

  it('reads a merge commit as one, skips an empty commit and hashes a binary change by its content (T5900)', () => {
    const { repo } = repoWithOrigin('merge-work-kinds');
    try {
      const binary = (branch: string, content: string): readonly WorkCommit[] | undefined => {
        repo.git('switch', '-q', '-c', branch, 'origin/main');
        commit(repo, 'b.bin', content, `binary ${branch}`);
        return git.workCommits(repo.dir, 'origin/main', 'HEAD');
      };
      const first = binary('one', 'a\0b');
      assert.equal(binary('same', 'a\0b')?.[0]?.patch, first?.[0]?.patch);
      assert.notEqual(binary('other', 'a\0c')?.[0]?.patch, first?.[0]?.patch, 'another binary content is another patch');

      repo.git('switch', '-q', '-c', 'side', 'one');
      const side = commit(repo, 'side.txt', 'side\n', 'side');
      repo.git('switch', '-q', 'one');
      repo.git('commit', '-q', '--allow-empty', '-m', 'empty');
      const own = commit(repo, 'own.txt', 'own\n', 'own');
      repo.git('merge', '-q', '--no-ff', '-m', 'merge side', 'side');
      const merge = repo.git('rev-parse', 'HEAD').trim();
      const work = git.workCommits(repo.dir, 'origin/main', 'HEAD') ?? [];
      assert.deepEqual(work.map((one) => one.subject).sort(), ['binary one', 'merge side', 'own', 'side']);
      assert.deepEqual(work.find((one) => one.sha === merge), { sha: merge, subject: 'merge side', merge: true, patch: '' });
      assert.ok([side, own].every((sha) => work.find((one) => one.sha === sha)?.merge === false));
    } finally {
      repo.remove();
    }
  });

  it("reads a range's commits, paths and files at either end", () => {
    const { repo } = repoWithOrigin('merge-range');
    try {
      repo.git('switch', '-q', '-c', 'feat');
      const first = commit(repo, 'package.json', '{"name": "app"}\n', 'manifest');
      const second = commit(repo, 'src/a b.ts', 'export {};\n', 'source');
      const base = git.mergeBase(repo.dir, 'origin/main', 'HEAD');
      assert.equal(base, git.sha(repo.dir, 'origin/main'));
      assert.deepEqual(git.commits(repo.dir, 'origin/main', 'HEAD'), [first, second]);
      assert.deepEqual(git.changedPaths(repo.dir, base ?? '', 'HEAD'), ['package.json', 'src/a b.ts']);
      assert.equal(git.fileAt(repo.dir, base ?? '', 'package.json'), undefined);
      assert.equal(git.fileAt(repo.dir, 'HEAD', 'package.json'), '{"name": "app"}\n');
      assert.equal(git.isAncestor(repo.dir, 'origin/main', 'HEAD'), true);
      assert.equal(git.isAncestor(repo.dir, 'HEAD', 'origin/main'), false);
      assert.equal(git.changedPaths(repo.dir, 'no-such-ref', 'HEAD'), undefined);
    } finally {
      repo.remove();
    }
  });

  it('reads the blob of each asked path at a commit, leaving out a path it has no file at', () => {
    const { repo } = repoWithOrigin('merge-blobs');
    try {
      const first = commit(repo, 'keys/a [1].pem', 'key one\n', 'key');
      commit(repo, 'keys/b.pem', 'key two\n', 'second key');
      const second = commit(repo, 'keys/a [1].pem', 'key one, changed\n', 'change the key');
      const asked = ['keys/a [1].pem', 'keys/b.pem', 'keys', 'keys/*.pem', 'gone.pem'];
      const blobOf = (ref: string, path: string): string => repo.git('rev-parse', `${ref}:${path}`).trim();
      assert.deepEqual(git.blobsAt(repo.dir, first, asked), new Map([['keys/a [1].pem', blobOf(first, 'keys/a [1].pem')]]));
      assert.deepEqual(
        git.blobsAt(repo.dir, second, asked),
        new Map([
          ['keys/a [1].pem', blobOf(second, 'keys/a [1].pem')],
          ['keys/b.pem', blobOf(second, 'keys/b.pem')],
        ]),
      );
      assert.notEqual(blobOf(first, 'keys/a [1].pem'), blobOf(second, 'keys/a [1].pem'));
      assert.deepEqual(git.blobsAt(repo.dir, second, []), new Map());
      assert.equal(git.blobsAt(repo.dir, 'no-such-ref', asked), undefined);
    } finally {
      repo.remove();
    }
  });

  it('names the Markdown pages holding a text at a commit, from any folder of the checkout, and tells none from no answer (T4875)', () => {
    const { repo } = repoWithOrigin('merge-pages');
    try {
      const first = commit(repo, 'docs/a b.md', '<!-- describes: src/a.ts -->\n', 'a page');
      commit(repo, 'docs/é.MD', 'x <!-- describes: src/b.ts -->\n', 'a page in capitals');
      commit(repo, 'src/a.ts', '// <!-- describes: src/a.ts -->\n', 'no page');
      commit(repo, 'docs/plain.md', 'describes nothing\n', 'a page without the text');
      repo.git('config', 'color.ui', 'always');
      const pages = (dir: string, ref: string, text: string): readonly string[] | undefined => {
        const found = git.pagesHolding(dir, ref, text);
        return found === undefined ? undefined : [...found].sort();
      };
      assert.deepEqual(pages(repo.dir, first, '<!-- describes:'), ['docs/a b.md']);
      assert.deepEqual(pages(repo.dir, 'HEAD', '<!-- describes:'), ['docs/a b.md', 'docs/é.MD']);
      assert.deepEqual(pages(join(repo.dir, 'src'), 'HEAD', '<!-- describes:'), ['docs/a b.md', 'docs/é.MD']);
      assert.deepEqual(pages(repo.dir, 'HEAD', 'held by no page'), []);
      assert.equal(pages(repo.dir, 'no-such-ref', '<!-- describes:'), undefined);
    } finally {
      repo.remove();
    }
  });

  it('names the last commit that changed each Markdown page, a merge that changed one by itself too (T4875)', () => {
    const { repo } = repoWithOrigin('merge-page-changes');
    try {
      repo.git('config', 'log.showSignature', 'true');
      repo.git('config', 'color.ui', 'always');
      const first = commit(repo, 'docs/a b.md', 'one\n', 'a page');
      const capitals = commit(repo, 'docs/é.MD', 'one\n', 'a page in capitals');
      const merged = commit(repo, 'docs/merged.md', 'one\n', 'a page the merge changes');
      commit(repo, 'src/a.ts', 'export {};\n', 'no page');
      const main = repo.git('symbolic-ref', '--short', 'HEAD').trim();
      repo.git('switch', '-q', '-c', 'side');
      const side = commit(repo, 'docs/side.md', 'side\n', 'a page on a side branch');
      repo.git('switch', '-q', main);
      const again = commit(repo, 'docs/a b.md', 'two\n', 'the page again');
      repo.git('merge', '-q', '--no-ff', '--no-commit', 'side');
      const merge = commit(repo, 'docs/merged.md', 'by the merge\n', 'merge side');

      const changes = git.pageChanges(join(repo.dir, 'src'), 'HEAD');
      const commitOf = (path: string): string | undefined => changes?.get(path)?.commit;
      assert.deepEqual(['docs/a b.md', 'docs/é.MD', 'docs/merged.md', 'docs/side.md', 'src/a.ts'].map(commitOf), [again, capitals, merge, side, undefined]);
      assert.equal(changes?.get('docs/a b.md')?.at.getTime(), Number(repo.git('show', '-s', '--no-show-signature', '--format=%ct', again).trim()) * 1000);
      assert.equal(git.pageChanges(repo.dir, first)?.get('docs/a b.md')?.commit, first);
      assert.equal(git.pageChanges(repo.dir, merged)?.get('docs/merged.md')?.commit, merged);
      assert.equal(git.pageChanges(repo.dir, 'no-such-ref'), undefined);
    } finally {
      repo.remove();
    }
  });

  it("gives a files read a limit that grows with the files it asks for, so a whole tree's read outlasts the query limit (T7724)", () => {
    assert.equal(batchReadLimitMs(0), QUERY_TIMEOUT_MS);
    assert.ok(batchReadLimitMs(200) > batchReadLimitMs(100));
    // A whole tree's sources, some 3,800 files, read in 9.9 s at rest: the limit leaves that read near four times as long.
    assert.ok(batchReadLimitMs(3_800) >= 4 * 9_900, String(batchReadLimitMs(3_800)));
  });

  it('reads the text of each asked file at a commit in one read, leaving out a path with no file and a folder (T4035)', () => {
    const { repo } = repoWithOrigin('merge-files');
    try {
      const first = commit(repo, 'src/a b.ts', 'export const a = "é";\n', 'source');
      commit(repo, 'src/a b.ts', 'export {};\n', 'change it');
      commit(repo, 'empty.txt', '', 'an empty file');
      const asked = ['src/a b.ts', 'src', 'gone.ts', 'empty.txt'];
      assert.deepEqual(git.filesAt(repo.dir, first, asked), new Map([['src/a b.ts', 'export const a = "é";\n']]));
      assert.deepEqual(
        git.filesAt(repo.dir, 'HEAD', asked),
        new Map([
          ['src/a b.ts', 'export {};\n'],
          ['empty.txt', ''],
        ]),
      );
      assert.deepEqual(git.filesAt(repo.dir, 'HEAD', []), new Map());
      assert.equal(git.filesAt(repo.dir, 'no-such-ref', asked), undefined);
      assert.equal(git.filesAt(repo.dir, 'HEAD', ['a\nb.ts']), undefined, 'a path cat-file --batch cannot be asked');
    } finally {
      repo.remove();
    }
  });

  it('reads the tree a commit makes, the same for two commits of the same files', () => {
    const { repo } = repoWithOrigin('merge-tree');
    try {
      const tree = git.treeOf(repo.dir, 'HEAD');
      assert.equal(tree, repo.git('rev-parse', 'HEAD^{tree}').trim());
      repo.git('commit', '-q', '--allow-empty', '-m', 'empty');
      assert.equal(git.treeOf(repo.dir, 'HEAD'), tree);
      assert.notEqual(git.sha(repo.dir, 'HEAD'), git.sha(repo.dir, 'HEAD~1'));
      assert.equal(git.treeOf(repo.dir, 'no-such-ref'), undefined);
    } finally {
      repo.remove();
    }
  });
});

describe('GIT_MERGE rebase', () => {
  it('rebases the branch onto a moved main', () => {
    const { repo } = repoWithOrigin('merge-rebase');
    try {
      repo.git('switch', '-q', '-c', 'feat');
      commit(repo, 'feat.txt', 'feat\n', 'feat');
      landElsewhere(repo, 'other.txt', 'other\n');
      git.fetch(repo.dir, ORIGIN);
      assert.deepEqual(git.rebase(repo.dir, 'origin/main'), { ok: true });
      assert.equal(git.isAncestor(repo.dir, 'origin/main', 'HEAD'), true);
    } finally {
      repo.remove();
    }
  });

  it('aborts a rebase that stops on a conflict and names the paths, leaving the branch as it was', () => {
    const { repo } = repoWithOrigin('merge-conflict');
    try {
      repo.git('switch', '-q', '-c', 'feat');
      const mine = commit(repo, 'app.txt', 'mine\n', 'mine');
      landElsewhere(repo, 'app.txt', 'theirs\n');
      git.fetch(repo.dir, ORIGIN);
      const stopped = git.rebase(repo.dir, 'origin/main');
      assert.deepEqual(stopped, {
        ok: false,
        reason:
          'rebase onto origin/main stopped (conflicts in app.txt); aborted, the branch is as it was; to land it, rebase onto origin/main by hand, resolve those files and merge again; a branch already pushed for review goes back to the same branch with --force-with-lease',
      });
      assert.equal(git.sha(repo.dir, 'HEAD'), mine);
      assert.equal(git.checkoutOf(repo.dir)?.branch, 'feat');
      assert.deepEqual(git.changes(repo.dir, true), []);
    } finally {
      repo.remove();
    }
  });
});

describe('catFileBatchOf reads git cat-file --batch output (T4035)', () => {
  const id = 'a'.repeat(40);

  it('reads each object by its byte size, a multi-byte and a line-break-holding text whole, and a missing name as undefined', () => {
    const output = Buffer.from(`${id} blob 3\né\n\nx:gone missing\n${id} tree 0\n\n${id} blob 4\na\nb\n\n`);
    assert.deepEqual(catFileBatchOf(output, 4), [{ type: 'blob', text: 'é\n' }, undefined, { type: 'tree', text: '' }, { type: 'blob', text: 'a\nb\n' }]);
  });

  it('tells nothing of output cut short, a size that does not match, or more answers than asked', () => {
    for (const text of [`${id} blob 3\nab`, `${id} blob 2\nabc\n`, `${id} blob 1\na\n${id} blob 1\nb\n`, '']) {
      assert.equal(catFileBatchOf(Buffer.from(text), 1), undefined, JSON.stringify(text));
    }
  });
});

describe('rebaseStopReason', () => {
  // Windows refuses such a file name on disk, so the conflict list is checked here rather than through a real rebase.
  it('names conflicting paths with a newline or ESC escaped, on the one line of the reason', () => {
    assert.equal(
      rebaseStopReason('origin/main', ['a\nb.txt', 'c\u001b[2J.txt'], 'git rebase failed', { ok: true }),
      'rebase onto origin/main stopped (conflicts in a\\nb.txt, c\\x1b[2J.txt); aborted, the branch is as it was; to land it, rebase onto origin/main by hand, resolve those files and merge again; a branch already pushed for review goes back to the same branch with --force-with-lease',
    );
  });

  it("gives git's own reason when nothing conflicts, and says when the abort failed too", () => {
    assert.equal(
      rebaseStopReason('origin/main', [], 'could not apply', { ok: false, reason: 'locked' }),
      'rebase onto origin/main stopped (could not apply); git rebase --abort failed too (locked): finish or abort it by hand',
    );
  });
});

describe('GIT_MERGE cleanup', () => {
  it("deletes the pushed branch on origin and here, and moves main where it is not checked out", () => {
    const { repo } = repoWithOrigin('merge-cleanup');
    try {
      repo.git('switch', '-q', '-c', 'feat');
      commit(repo, 'feat.txt', 'feat\n', 'feat');
      repo.git('push', '-q', 'origin', 'feat', 'HEAD:main');
      git.fetch(repo.dir, ORIGIN);
      assert.deepEqual(git.deleteRemoteBranch(repo.dir, 'feat'), { ok: true });
      assert.equal(git.remoteHead(repo.dir, ORIGIN, 'feat'), undefined);
      assert.deepEqual(git.detach(repo.dir), { ok: true });
      assert.deepEqual(git.deleteBranch(repo.dir, 'feat'), { ok: true });
      assert.equal(git.sha(repo.dir, 'refs/heads/feat'), undefined);
      assert.deepEqual(git.updateLocalBranch(repo.dir, ORIGIN, 'main'), { kind: 'updated' });
      assert.equal(git.sha(repo.dir, 'refs/heads/main'), git.sha(repo.dir, 'origin/main'));
      assert.deepEqual(git.checkout(repo.dir, 'main'), { ok: true });
      assert.equal(git.checkoutOf(repo.dir)?.branch, 'main');
      assert.equal(git.deleteBranch(repo.dir, 'feat').ok, false);
    } finally {
      repo.remove();
    }
  });

  it('refuses a branch or commit name that git would read as an option, leaving HEAD and the branch as they were', () => {
    const { repo } = repoWithOrigin('merge-dash');
    try {
      const head = git.sha(repo.dir, 'HEAD');
      assert.deepEqual(git.checkout(repo.dir, '--orphan'), { ok: false, reason: 'git checkout refused "--orphan": a branch or commit name never starts with "-"' });
      assert.deepEqual(git.resetTo(repo.dir, '--hard'), { ok: false, reason: 'git reset --keep refused "--hard": a branch or commit name never starts with "-"' });
      assert.deepEqual(git.detachAt(repo.dir, '--orphan'), { ok: false, reason: 'git switch --detach refused "--orphan": a branch or commit name never starts with "-"' });
      assert.equal(git.sha(repo.dir, 'HEAD'), head);
      assert.equal(git.checkoutOf(repo.dir)?.branch, 'main');
    } finally {
      repo.remove();
    }
  });

  it('checks out a branch named like a file in the checkout', () => {
    const { repo } = repoWithOrigin('merge-file-named');
    try {
      repo.git('branch', 'app.txt');
      assert.deepEqual(git.checkout(repo.dir, 'app.txt'), { ok: true });
      assert.equal(git.checkoutOf(repo.dir)?.branch, 'app.txt');
      assert.deepEqual(git.changes(repo.dir, true), []);
    } finally {
      repo.remove();
    }
  });

  it('resets the checkout back to a commit, and refuses where a local change would be lost', () => {
    const { repo } = repoWithOrigin('merge-reset');
    try {
      const before = git.sha(repo.dir, 'HEAD');
      assert.ok(before !== undefined);
      const after = commit(repo, 'other.txt', 'other\n', 'other');
      repo.write('other.txt', 'edited\n');
      assert.equal(git.resetTo(repo.dir, before).ok, false);
      assert.equal(git.sha(repo.dir, 'HEAD'), after);
      repo.git('checkout', '--', 'other.txt');
      assert.deepEqual(git.resetTo(repo.dir, before), { ok: true });
      assert.equal(git.sha(repo.dir, 'HEAD'), before);
      assert.deepEqual(git.changes(repo.dir, true), []);
    } finally {
      repo.remove();
    }
  });

  it('moves a checkout on no branch to a commit, and refuses where a local change would be lost (T4280)', () => {
    const { repo } = repoWithOrigin('merge-detach-at');
    try {
      const before = git.sha(repo.dir, 'HEAD');
      assert.ok(before !== undefined);
      const after = commit(repo, 'other.txt', 'other\n', 'other');
      assert.deepEqual(git.detachAt(repo.dir, before), { ok: true });
      assert.deepEqual([git.sha(repo.dir, 'HEAD'), git.checkoutOf(repo.dir)?.branch], [before, undefined]);
      repo.write('other.txt', 'mine\n');
      assert.equal(git.detachAt(repo.dir, after).ok, false);
      assert.equal(git.sha(repo.dir, 'HEAD'), before);
      repo.git('clean', '-fq', '--', 'other.txt');
      assert.deepEqual(git.detachAt(repo.dir, after), { ok: true });
      assert.deepEqual([git.sha(repo.dir, 'HEAD'), git.changes(repo.dir, true)], [after, []]);
    } finally {
      repo.remove();
    }
  });

  it('leaves main alone where another checkout has it, and fast-forwards that checkout instead', () => {
    const { repo } = repoWithOrigin('merge-follow');
    const linked = join(repo.outside, 'feat');
    try {
      repo.git('worktree', 'add', '-q', '-b', 'feat', linked);
      const landed = landElsewhere(repo, 'other.txt', 'other\n');
      git.fetch(linked, ORIGIN);
      assert.deepEqual(git.updateLocalBranch(linked, ORIGIN, 'main'), { kind: 'checkedOut' });
      assert.equal(git.isAncestor(repo.dir, 'HEAD', landed), true);
      assert.deepEqual(git.fastForward(repo.dir, landed), { ok: true });
      assert.equal(git.sha(repo.dir, 'HEAD'), landed);
      const side = repo.git('commit-tree', 'HEAD~1^{tree}', '-p', 'HEAD~1', '-m', 'side').trim();
      assert.equal(git.fastForward(repo.dir, side).ok, false);
      assert.equal(git.sha(repo.dir, 'HEAD'), landed);
    } finally {
      repo.remove();
    }
  });
});

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createGitFeed } from '../lib/git-objects.ts';
import { createGit } from '../lib/git.ts';
import { TempRepo } from '../lib/temp-repo.ts';
import { scrubPushed } from './pushed.ts';

const TERM = 'Acme';
const FOUND = 'private denylist term';
// Built at runtime, so this file holds no raw invisible character.
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);

describe('scrubPushed', () => {
  let repo: TempRepo;
  let denylist: string;
  beforeEach(() => {
    repo = new TempRepo('scrub-pushed').init();
    denylist = join(repo.outside, 'denylist.txt');
    writeFileSync(denylist, `${TERM}\n`);
    repo.write('a.txt', 'a\n');
    commit('base');
    onRemote('HEAD');
  });
  afterEach(() => repo.remove());

  function commit(message: string): string {
    repo.git('add', '-A');
    repo.git('commit', '-q', '--allow-empty', '-m', message);
    return head();
  }
  const head = (): string => repo.git('rev-parse', 'HEAD').trim();
  /** Makes the remote's main hold `revision`, as a fetch would. */
  const onRemote = (revision: string): string => repo.git('update-ref', 'refs/remotes/origin/main', revision);

  async function scan(tip = 'HEAD', remote = 'origin'): Promise<{ readonly status: number; readonly out: string }> {
    const out: string[] = [];
    const status = await scrubPushed(
      { tip, remote, denylistPath: denylist },
      { git: createGit(repo.dir, repo.env), feed: createGitFeed(repo.dir, repo.env), readFile: (path) => readFile(path), out: (line) => out.push(line) },
    );
    return { status, out: out.join('\n') };
  }

  it('passes a clean push and says what it scanned', async () => {
    repo.write('b.txt', 'b\n');
    const tip = commit('add b');
    const { status, out } = await scan();
    assert.equal(status, 0, out);
    assert.match(out, new RegExp(`^scrub: clean \\(${tip.slice(0, 12)}: 2 path\\(s\\) of its tree, 1 commit\\(s\\) not on origin/main with 0 more version\\(s\\), 0 binary skipped, \\d+ rule\\(s\\)\\)$`));
  });

  it('refuses a term one commit adds and a later one removes, though the final tree equals a clean one (C1)', async () => {
    repo.write('a.txt', `${TERM}\n`);
    const added = commit('one');
    repo.write('a.txt', 'a\n');
    commit('two');
    assert.equal(repo.git('rev-parse', 'HEAD^{tree}'), repo.git('rev-parse', 'origin/main^{tree}'));
    const { status, out } = await scan();
    assert.equal(status, 1);
    assert.match(out, new RegExp(`^a\\.txt \\(as commit ${added.slice(0, 12)} adds it\\):1:1 .*${FOUND}`));
  });

  it('refuses a term in a commit message', async () => {
    const tip = commit(`fix: for ${TERM}`);
    const { status, out } = await scan();
    assert.equal(status, 1);
    assert.match(out, new RegExp(`^commit ${tip.slice(0, 12)} message:1:10 .*${FOUND}`));
  });

  it('refuses a term already on the remote, whatever the push itself adds: another route may have brought it (C3)', async () => {
    repo.write('old.txt', `${TERM}\n`);
    commit('old');
    onRemote('HEAD');
    const { status, out } = await scan();
    assert.equal(status, 1);
    assert.match(out, /^old\.txt:1:1 /);
    assert.match(out, / 0 commit\(s\) not on origin\/main /);
  });

  it("refuses a term in a commit the remote's topic branch holds already, but its main does not", async () => {
    repo.write('a.txt', `${TERM}\n`);
    const pushed = commit(`fix: for ${TERM}`);
    repo.git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    repo.write('a.txt', 'a\n');
    commit('clean again');
    const { status, out } = await scan();
    assert.equal(status, 1);
    assert.match(out, new RegExp(`^a\\.txt \\(as commit ${pushed.slice(0, 12)} adds it\\):1:1 `));
    assert.match(out, new RegExp(`^commit ${pushed.slice(0, 12)} message:1:10 `, 'm'));
  });

  it('counts the commits no branch of the remote holds when it has no main', async () => {
    repo.git('update-ref', 'refs/remotes/fork/topic', 'HEAD');
    commit('new');
    const { status, out } = await scan('HEAD', 'fork');
    assert.equal(status, 0, out);
    assert.match(out, / 1 commit\(s\) not on a branch of fork /);
  });

  it('refuses text a merge wrote that neither parent holds', async () => {
    repo.git('checkout', '-q', '-b', 'side');
    repo.write('side.txt', 's\n');
    commit('side');
    repo.git('checkout', '-q', '-b', 'topic', 'origin/main');
    repo.write('topic.txt', 't\n');
    commit('topic');
    repo.git('merge', '-q', '--no-ff', '--no-commit', 'side');
    repo.write('side.txt', `${TERM}\n`);
    commit('merge');
    repo.write('side.txt', 's\n');
    commit('clean again');
    const { status, out } = await scan();
    assert.equal(status, 1);
    assert.match(out, /^side\.txt \(as commit [0-9a-f]{12} adds it\):1:1 /);
  });

  it('refuses a term in a path whose content was seen under another name, renamed or since deleted', async () => {
    repo.git('mv', 'a.txt', `${TERM}.txt`);
    commit('rename');
    repo.git('mv', `${TERM}.txt`, 'a.txt');
    commit('back');
    const { status, out } = await scan();
    assert.equal(status, 1);
    assert.match(out, new RegExp(FOUND));
  });

  it('refuses a raw invisible character', async () => {
    repo.write('b.txt', `x${ZERO_WIDTH_SPACE}y\n`);
    commit('b');
    const { status, out } = await scan();
    assert.equal(status, 1);
    assert.match(out, /b\.txt.* raw invisible character: spell its escape/);
    assert.equal(out.includes(ZERO_WIDTH_SPACE), false);
  });

  it("scans a symbolic link's target, and a submodule by its path alone", async () => {
    const target = join(repo.outside, 'target');
    writeFileSync(target, `../${TERM}/x`);
    const blob = repo.git('hash-object', '-w', target).trim();
    repo.git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor/sub`);
    repo.git('commit', '-q', '-m', 'submodule');
    assert.equal((await scan()).status, 0, "a submodule's commit is not in this repo, and no fault");
    repo.git('update-index', '--add', '--cacheinfo', `120000,${blob},link`);
    repo.git('commit', '-q', '-m', 'link');
    const { status, out } = await scan();
    assert.equal(status, 1);
    assert.match(out, /^link:1:4 /);
  });

  it('passes over a binary, counting it, and adds nothing for a deletion', async () => {
    repo.write('data.bin', `\0${TERM}`);
    commit('binary');
    repo.git('rm', '-q', 'a.txt');
    commit('delete');
    const { status, out } = await scan();
    assert.equal(status, 0, out);
    assert.match(out, / 1 path\(s\) of its tree, 2 commit\(s\) .* 1 binary skipped/);
  });

  it('scans a commit that is not checked out, and a first commit with no parent', async () => {
    repo.git('checkout', '-q', '--orphan', 'root');
    repo.write('first.txt', `${TERM}\n`);
    const first = commit('first');
    repo.git('rm', '-q', 'first.txt');
    const second = commit('second');
    repo.git('checkout', '-q', '--detach', 'origin/main');
    const { status, out } = await scan(second);
    assert.equal(status, 1);
    assert.match(out, new RegExp(`^first\\.txt \\(as commit ${first.slice(0, 12)} adds it\\)`));
  });

  it('refuses a remote with no branch known here, a URL too, naming the fix instead of passing', async () => {
    for (const remote of ['fork', 'https://example.invalid/repo.git']) {
      const { status, out } = await scan('HEAD', remote);
      assert.equal(status, 2);
      assert.match(out, /^scrub: no branch of .* is known here, .* run `git fetch /);
    }
  });

  it('fails on an object the repo lacks and on a tip that is no commit, and exits 2 with no denylist to read', async () => {
    const id = repo.git('rev-parse', 'HEAD:a.txt').trim();
    rmSync(join(repo.dir, '.git', 'objects', id.slice(0, 2), id.slice(2)), { force: true });
    await assert.rejects(scan(), new RegExp(`did not give object ${id}`));
    await assert.rejects(scan('nowhere'), /rev-parse/);
    rmSync(denylist);
    const unread = await scan();
    assert.equal(unread.status, 2);
    assert.match(unread.out, /refusing to scan without it/);
  });
});

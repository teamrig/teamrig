import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { findGitInvocations, type ConfigValue } from '../push-guard/invocations.ts';
import { parsePush, type PushCommand } from '../push-guard/push.ts';
import { beforePushes, type GitAnswer, type PushReads } from './push-destination.ts';
import { pushRefs, type PushRefs, type SentRef } from './push-refs.ts';

/** The refs the last push of `line` sends, run in `cwd`. */
async function refsOf(line: string, reads: PushReads, cwd: string): Promise<PushRefs> {
  const context = { cwd, home: '/u', dialect: 'bash' } as const;
  const found = findGitInvocations(line, { ...context, git: { config: () => ({ kind: 'unset' }) } });
  const pushes = found.invocations.map(parsePush).filter((read): read is PushCommand => read !== undefined);
  const [push, before] = [pushes.at(-1), beforePushes(line, context, pushes).at(-1)];
  assert.ok(push !== undefined && before !== undefined, `a push in: ${line}`);
  return pushRefs(push, before, reads);
}

const why = (found: PushRefs): string => (found.kind === 'unreadable' ? found.why : `lists ${found.refs.length} refs`);

describe('pushRefs with git itself', () => {
  const repo = new TempRepo('push-refs').init();
  after(() => repo.remove());
  const git = (dir: string, args: readonly string[]): GitAnswer => {
    const run = spawnSync('git', args, { cwd: dir, env: repo.env, encoding: 'utf8' });
    return { status: run.status, stdout: run.stdout };
  };
  const reads: PushReads = {
    git,
    repo: {
      branch: (dir) => ({ ok: true, value: git(dir, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim() || undefined }),
      config: (dir, key): ConfigValue => {
        const { status, stdout } = git(dir, ['config', '--get', key]);
        return status === 0 ? { kind: 'set', value: stdout.trim() } : { kind: 'unset' };
      },
    },
    codeHost: 'github.com',
  };
  const far = join(repo.outside, 'far.git');
  const commit = (text: string): void => void repo.git('commit', '-q', '--allow-empty', '-m', text);

  // The other side has main at its first commit and `old`; `side` is a tag only its `old` leads to.
  repo.git('init', '-q', '--bare', far);
  repo.git('remote', 'add', 'origin', far);
  repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  commit('one');
  repo.git('tag', '-a', 'v1', '-m', 'v1');
  repo.git('checkout', '-q', '-b', 'old');
  commit('old');
  repo.git('tag', '-a', 'side', '-m', 'side');
  repo.git('push', '-q', '--no-follow-tags', 'origin', 'main', 'old');
  repo.git('checkout', '-q', 'main');
  commit('two');
  repo.git('tag', '-a', 'nested', '-m', 'nested', 'v1');
  repo.git('tag', '-a', 'onatree', '-m', 'onatree', 'main^{tree}');
  repo.git('tag', 'light');
  repo.git('checkout', '-q', '-b', 'feature');
  repo.write('note.txt', 'text\n');
  repo.git('add', 'note.txt');
  commit('three');
  repo.git('tag', '-a', 'v2', '-m', 'v2');
  repo.git('branch', 'wip/a');
  repo.git('branch', 'wip/b', 'main');
  repo.git('checkout', '-q', '-b', 'alone', 'main');
  commit('four');
  repo.git('tag', '-a', 'far-off', '-m', 'far-off');
  repo.git('checkout', '-q', 'feature');
  repo.git('notes', 'add', '-m', 'a note', 'main');
  repo.git('update-ref', 'refs/other/blob', repo.git('rev-parse', 'feature:note.txt').trim());

  const refsIn = (dir: string): Map<string, string> =>
    new Map(
      git(dir, ['for-each-ref', '--format=%(refname) %(objectname)'])
        .stdout.split(/\r?\n/)
        .filter((row) => row !== '')
        .map((row): [string, string] => [row.slice(0, row.indexOf(' ')), row.slice(row.indexOf(' ') + 1)]),
    );

  // Asked of git once: every push below is a dry run, so the other side stays as it is.
  const there = refsIn(far);
  const commits = new Map<string, boolean>();
  /** True when `id` leads to a commit; kept, as an id names the same object for good. */
  function isCommit(id: string): boolean {
    const found = commits.get(id) ?? git(repo.dir, ['cat-file', '-e', `${id}^{commit}`]).status === 0;
    commits.set(id, found);
    return found;
  }

  /** The refs of `sent` that go to the other side as it stands, its marks settled as git would settle them. */
  function settled(sent: readonly SentRef[]): string[] {
    const goes = sent.filter(({ dst, only }) => only === undefined || there.has(dst) === (only === 'known'));
    const sure = goes.filter(({ only }) => only === undefined || only === 'known');
    const after = [...new Map([...there, ...sure.map(({ dst, id }): [string, string] => [dst, id])]).values()];
    const reached = goes.some(({ only }) => only === 'reached');
    const led = reached ? git(repo.dir, ['for-each-ref', '--format=%(refname)', ...after.filter(isCommit).map((id) => `--merged=${id}`), 'refs/tags/']).stdout.split(/\r?\n/) : [];
    return goes
      .filter(({ dst, only }) => only !== 'reached' || led.includes(dst))
      .map(({ dst, id }) => `${dst} ${id}`)
      .sort();
  }

  /** What git itself names for the same push; undefined when it refuses. */
  function dryRun(line: string): string[] | undefined {
    const words = line.replaceAll("'", '').split(' ').slice(1);
    const run = spawnSync('git', [words[0] ?? '', '--dry-run', ...(words[0] === 'push' ? ['--porcelain'] : []), ...words.slice(1)], { cwd: repo.dir, env: repo.env, encoding: 'utf8' });
    if (run.status !== 0) {
      return undefined;
    }
    const rows = run.stdout.split(/\r?\n/).map((row) => /^[ +*=!]\t([^\t]+):([^\t:]+)\t/.exec(row)).filter((row) => row !== null);
    const ids = rows.length === 0 ? [] : repo.git('rev-parse', ...rows.map(([, from = '']) => from)).trim().split(/\r?\n/);
    assert.equal(ids.length, rows.length, `one id for each ref git names for ${line}`);
    return rows.map(([, , to = ''], at) => `${to} ${ids[at]}`).sort();
  }

  type Setting = readonly [key: string, value: string];
  const configFile = join(repo.dir, '.git', 'config');
  const config = readFileSync(configFile, 'utf8');
  /** Runs `work` with `settings` in the repository's config, and puts the file back as it was. */
  async function having(settings: readonly Setting[], work: () => Promise<void>): Promise<void> {
    settings.forEach(([key, value]) => repo.git('config', '--add', key, value));
    try {
      await work();
    } finally {
      writeFileSync(configFile, config);
    }
  }

  /** Holds the refs of `line` equal to git's own, and their short names to `names`. */
  async function same(line: string, names: string, settings: readonly Setting[] = []): Promise<void> {
    const what = `${line} ${JSON.stringify(settings)}`;
    await having(settings, async () => {
      const found = await refsOf(line, reads, repo.dir);
      assert.ok(found.kind === 'refs', `${what}: ${why(found)}`);
      const ours = settled(found.refs);
      assert.deepEqual(ours, dryRun(line), what);
      assert.equal(ours.map((row) => row.replace(/^refs\/| .*$/g, '')).join(' '), names, what);
    });
  }

  /** Holds a push git refuses to one we call unreadable. */
  async function refused(line: string, reason: RegExp, settings: readonly Setting[] = []): Promise<void> {
    await having(settings, async () => {
      assert.equal(dryRun(line), undefined, `git refuses ${line}`);
      assert.match(why(await refsOf(line, reads, repo.dir)), reason, line);
    });
  }

  it('names what the refspecs of the line send, by the name on the other side', async () => {
    await same('git push origin main:refs/heads/x', 'heads/x');
    await same('git push origin +main:x', 'heads/x');
    await same('git push origin v1:x', 'tags/x');
    await same('git push origin main~1:refs/heads/x', 'heads/x');
    await same('git push origin @:x HEAD', 'heads/feature heads/x');
    await same('git push origin main heads/wip/a refs/tags/v1 light', 'heads/main heads/wip/a tags/light tags/v1');
    await same('git push origin +wip/b', 'heads/wip/b');
    await same('git push origin @', 'heads/feature');
    await same('git push origin refs/notes/commits refs/other/blob nested onatree', 'notes/commits other/blob tags/nested tags/onatree');
    await same('git push origin tag v1 tag nested', 'tags/nested tags/v1');
    await same('git push origin origin/main:refs/heads/x', 'heads/x');
  });

  it('gives a tag its own id, not the one of what it names', async () => {
    const found = await refsOf('git push origin nested', reads, repo.dir);
    assert.deepEqual(found, { kind: 'refs', refs: [{ dst: 'refs/tags/nested', id: repo.git('rev-parse', 'refs/tags/nested').trim(), only: undefined }], submodules: false });
  });

  it('names every ref a wildcard or an option for all of them sends', async () => {
    const heads = 'heads/alone heads/feature heads/main heads/old heads/wip/a heads/wip/b';
    const tags = 'tags/far-off tags/light tags/nested tags/onatree tags/side tags/v1 tags/v2';
    await same("git push origin 'refs/heads/wip/*'", 'heads/wip/a heads/wip/b');
    await same("git push origin 'refs/heads/wip/*:refs/heads/x-*'", 'heads/x-a heads/x-b');
    await same("git push origin 'refs/heads/wip/*:refs/heads/x-*' 'refs/heads/*:refs/heads/y/*'", 'heads/x-a heads/x-b heads/y/alone heads/y/feature heads/y/main heads/y/old');
    await same("git push origin 'refs/heads/*' ^refs/heads/alone '^refs/heads/w*'", 'heads/feature heads/main heads/old');
    await same("git push origin 'wip*'", '');
    await same('git push origin main alone ^refs/heads/alone', 'heads/main');
    await same('git push origin main alone ^alone', 'heads/alone heads/main');
    await same('git push origin alone:refs/heads/x main:refs/heads/alone ^refs/heads/alone', 'heads/x');
    await same("git push origin 'refs/heads/wip/*:refs/heads/x-*' ^refs/heads/wip/a ^refs/heads/x-b", 'heads/x-a');
    await same('git push origin ^refs/heads/alone', '');
    await same('git push --all origin', heads);
    await same('git push --branches origin', heads);
    await same('git push --tags origin', tags);
    await same('git push --tags origin main', `heads/main ${tags}`);
    await same("git push origin tag 'v*'", 'tags/v1 tags/v2');
    const every = `${heads} notes/commits other/blob remotes/origin/main remotes/origin/old ${tags}`;
    await same('git push --mirror origin', every);
    for (const line of ['git push origin', 'git push --all origin']) {
      await same(line, every, [['remote.origin.mirror', 'true']]);
    }
    await same('git push --mirror origin', 'heads/m', [['remote.origin.push', 'refs/heads/main:refs/heads/m']]);
  });

  it('marks the matching branches as sent only where the other side has them', async () => {
    for (const line of ['git push origin :', 'git push origin +:']) {
      await same(line, 'heads/main heads/old');
    }
    const found = await refsOf('git push origin :', reads, repo.dir);
    assert.ok(found.kind === 'refs');
    assert.deepEqual(found.refs.map(({ dst, only }) => `${dst} ${only}`), ['alone', 'feature', 'main', 'old', 'wip/a', 'wip/b'].map((name) => `refs/heads/${name} known`));
  });

  const upstream = (merge: string, remote = 'origin'): Setting[] => [
    ['branch.feature.remote', remote],
    ['branch.feature.merge', merge],
  ];

  it('goes by push.default when nothing else says what to send', async () => {
    for (const mode of ['simple', 'current', 'upstream', 'tracking']) {
      await same('git push origin', 'heads/feature', [['push.default', mode], ...upstream('refs/heads/feature')]);
      await same('git push', 'heads/feature', [['push.default', mode], ...upstream('refs/heads/feature')]);
    }
    await same('git push origin', 'heads/x', [['push.default', 'upstream'], ...upstream('refs/heads/x')]);
    await same('git push origin', 'heads/feature', [['push.default', 'current'], ...upstream('refs/heads/x')]);
    await same('git push origin', 'heads/main heads/old', [['push.default', 'matching']]);
    await same('git push origin', 'heads/feature', [['push.autoSetupRemote', 'true']]);
    await same('git push origin', 'heads/feature', upstream('refs/heads/x', 'another'));
  });

  it("lists nothing under push.default nothing, and the branch's own name where git refuses for want of an upstream", async () => {
    const listed = async (settings: readonly Setting[]): Promise<string[]> => {
      let names: string[] = [];
      await having(settings, async () => {
        assert.equal(dryRun('git push origin'), undefined);
        const found = await refsOf('git push origin', reads, repo.dir);
        assert.ok(found.kind === 'refs');
        names = found.refs.map(({ dst }) => dst);
      });
      return names;
    };
    assert.deepEqual(await listed([['push.default', 'nothing'], ['push.followTags', 'true']]), []);
    assert.deepEqual(await listed([]), ['refs/heads/feature']);
    assert.deepEqual(await listed([['push.default', 'upstream']]), ['refs/heads/feature']);
    assert.deepEqual(await listed([['push.default', 'upstream'], ...upstream('refs/heads/x', 'another')]), ['refs/heads/feature']);
  });

  it("goes by the remote's own refspecs, for a push with none and for a name alone", async () => {
    const own: Setting[] = [['remote.origin.push', 'refs/heads/main:refs/heads/m'], ['remote.origin.push', '+refs/heads/wip/*:refs/heads/x/*'], ['remote.origin.push', 'HEAD']];
    await same('git push origin', 'heads/feature heads/m heads/x/a heads/x/b', own);
    await same('git push origin main wip/a alone', 'heads/alone heads/m heads/x/a', own);
    await same('git push origin main:main +wip/a', 'heads/main heads/wip/a', own);
    await same('git push origin tag v1', 'tags/v1', [['remote.origin.push', 'refs/tags/*:refs/heads/*']]);
    await same('git push --all origin', 'heads/alone heads/feature heads/main heads/old heads/wip/a heads/wip/b', own);
    const leaving = (value: string, left: string): Setting[] => [['remote.origin.push', value], ['remote.origin.push', `^refs/heads/${left}`]];
    await same('git push origin main wip/a', 'heads/x/main heads/x/wip/a', leaving('refs/heads/*:refs/heads/x/*', 'main'));
    await same('git push origin wip/a', 'heads/wip/a', leaving('refs/heads/*:refs/heads/wip/*', 'a'));
    await same('git push origin main', 'heads/main', leaving('refs/heads/main:refs/heads/m', 'main'));
    await same('git push origin', '', leaving('refs/heads/main:refs/heads/m', 'm'));
    await same('git push origin feature main', 'heads/main heads/x', [['push.default', 'upstream'], ...upstream('refs/heads/x')]);
    await same('git push origin HEAD', 'heads/feature', [['push.default', 'upstream'], ...upstream('refs/heads/x')]);
  });

  it('adds the annotated tags that follow, by the line or by the config', async () => {
    const follow: Setting[] = [['push.followTags', 'true']];
    // `side` hangs on a branch only the other side's own refs reach, and goes all the same.
    await same('git push --follow-tags origin main', 'heads/main tags/nested tags/side tags/v1');
    await same('git push origin feature', 'heads/feature tags/nested tags/side tags/v1 tags/v2', follow);
    await same('git push --no-follow-tags origin feature', 'heads/feature', follow);
    await same('git push --follow-tags origin refs/other/blob onatree', 'other/blob tags/nested tags/onatree tags/side tags/v1');
    await same('git push --follow-tags origin main ^refs/tags/nested', 'heads/main tags/side tags/v1');
    await same('git push --follow-tags origin main alone ^refs/heads/alone', 'heads/main tags/far-off tags/nested tags/side tags/v1');
    await same('git push origin --delete main', 'tags/nested tags/side tags/v1', follow);
    const found = await refsOf('git push --follow-tags origin main', reads, repo.dir);
    assert.ok(found.kind === 'refs');
    assert.deepEqual(found.refs.map(({ dst, only }) => `${dst.replace('refs/', '')} ${only}`), ['heads/main undefined', 'tags/far-off reached', 'tags/nested missing', 'tags/side reached', 'tags/v1 missing', 'tags/v2 reached']);
  });

  it('lists nothing for a push that sends no text', async () => {
    await same('git push origin :refs/heads/old', '');
    await same('git push --delete origin old', '');
    for (const line of ['git push --dry-run origin main', 'git push --help', 'git push --delete -- origin "$B"']) {
      assert.deepEqual(await refsOf(line, reads, repo.dir), { kind: 'refs', refs: [], submodules: false }, line);
    }
  });

  it('cannot read what git refuses', async () => {
    repo.git('branch', 'both', 'main');
    repo.git('tag', 'both');
    await refused('git push origin both', /names more than one ref/);
    repo.git('tag', '-d', 'both');
    repo.git('branch', '-D', 'both');
    await refused('git push origin nowhere', /names no object/);
    // A dry run takes a full id as it is; the push itself has no such object to send.
    assert.match(why(await refsOf(`git push origin ${'1'.repeat(40)}:refs/heads/x`, reads, repo.dir)), /names no object/);
    await refused('git push origin main~1:x', /cannot be told/);
    await refused('git push origin main~1', /cannot be told/);
    await refused('git push origin main:', /form git refuses/);
    await refused("git push origin 'refs/heads/*:refs/heads/x'", /form git refuses/);
    await refused("git push origin 'refs/heads/*/*'", /form git refuses/);
    await refused("git push origin 'refs/heads/*/*:refs/heads/x/*'", /form git refuses/);
    await refused("git push origin 'refs/heads/*:refs/heads/x/*/*'", /form git refuses/);
    await refused('git push origin tag', /form git refuses/);
    await refused("git push origin 'refs/heads/*:refs/heads/*' '^refs/heads/main:refs/heads/x'", /form git refuses/);
    await refused("git push origin 'refs/heads/*:refs/heads/*' '^refs/heads/main:'", /form git refuses/);
    await refused('git push origin', /cannot read/, [['push.default', 'odd']]);
  });

  it('goes by the branch a symbolic one stands for', async () => {
    repo.git('symbolic-ref', 'refs/heads/alias', 'refs/heads/main');
    await same('git push origin alias', 'heads/main');
    repo.git('symbolic-ref', '-d', 'refs/heads/alias');
  });

  it('cannot tell the name a detached HEAD goes by, only the one the line gives it', async () => {
    repo.git('checkout', '-q', '--detach', 'main');
    await refused('git push origin', /no branch is checked out/);
    await refused('git push origin HEAD', /cannot be told/);
    await same('git push origin HEAD:refs/heads/x', 'heads/x');
    repo.git('checkout', '-q', 'feature');
  });

  it('reads the pushes that go by no config', async () => {
    const own: Setting[] = [['remote.origin.push', 'refs/heads/main:refs/heads/m'], ['push.followTags', 'true'], ['push.default', 'upstream'], ...upstream('refs/heads/x')];
    await having(own, async () => {
      for (const [line, names] of [
        [`git send-pack ${far} main feature:y`, ['refs/heads/main', 'refs/heads/y']],
        [`git http-push ${far} feature`, ['refs/heads/feature']],
        [`git send-pack --all ${far}`, ['alone', 'feature', 'main', 'old', 'wip/a', 'wip/b'].map((name) => `refs/heads/${name}`)],
      ] as const) {
        const found = await refsOf(line, reads, repo.dir);
        assert.ok(found.kind === 'refs', why(found));
        assert.deepEqual(found.refs.map(({ dst, only }) => (only === undefined ? dst : `${dst} ${only}`)), names, line);
      }
    });
  });
});

describe('pushRefs: what it cannot read, and what it asks', () => {
  const ID = 'a'.repeat(40);
  const LIST = `refs/heads/main\0${ID}\0commit\0\0\n`;
  /** Git with one branch, `main`, checked out, and these config entries. */
  const fake = (config = '', answer: (args: readonly string[]) => GitAnswer | undefined = () => undefined): { readonly reads: PushReads; readonly asked: string[] } => {
    const asked: string[] = [];
    const git = (_dir: string, args: readonly string[]): GitAnswer => {
      asked.push(args.join(' '));
      return answer(args) ?? (args[0] === 'config' ? { status: config === '' ? 1 : 0, stdout: config } : { status: 0, stdout: LIST });
    };
    return { asked, reads: { git, repo: { branch: () => ({ ok: true, value: 'main' }), config: () => ({ kind: 'unset' }) }, codeHost: 'github.com', platform: 'linux' } };
  };
  const read = (line: string, reads = fake().reads): Promise<PushRefs> => refsOf(line, reads, '/w/app');

  it('reads no push whose words or folder are only known when the line runs, asking git nothing', async () => {
    for (const line of [
      ...['git push origin "$B"', 'git push origin $X main', 'git push origin main:"$B"', 'git push origin ma*', 'git push -o $X origin main', 'git push $R main', 'git push --$X origin main'],
      ...['git send-pack --stdin origin', 'git subtree push -P lib origin main', 'cd "$D" && git push origin main', 'git -c push.default=matching push origin'],
      ...['git commit -m x && git push origin main', 'git fetch; git push origin main', 'git remote add x y; git push origin main'],
    ]) {
      const { reads, asked } = fake();
      assert.equal((await read(line, reads)).kind, 'unreadable', line);
      assert.deepEqual(asked, [], line);
    }
    // A share is on no drive of a Windows host under the path rules of every host the spec runs on.
    assert.equal((await read('cd //server/share/app && git push origin main', { ...fake().reads, platform: 'win32' })).kind, 'unreadable');
  });

  it('reads no push after one into a folder, nor one that runs with another git config', async () => {
    for (const line of ['git push . main:release; git push origin main', 'sudo git push origin main', 'wsl git push origin main']) {
      assert.match(why(await read(line)), /^an earlier command or a setting on the line/, line);
    }
  });

  it('reads no push of a remote-tracking ref after one to a code host, but one of a branch', async () => {
    const { reads } = fake('', (args) => (args[0] === 'remote' ? { status: 0, stdout: 'https://github.com/acme/web.git\n' } : undefined));
    assert.match(why(await read('git push first HEAD:x; git push second first/x:refs/heads/x', reads)), /^an earlier command or a setting on the line/);
    assert.equal((await read('git push first HEAD:x; git push second main', reads)).kind, 'refs');
  });

  it('reads the config and the refs in one call each', async () => {
    const { reads, asked } = fake();
    assert.deepEqual(await read('git push origin main', reads), { kind: 'refs', refs: [{ dst: 'refs/heads/main', id: ID, only: undefined }], submodules: false });
    assert.deepEqual(asked.map((query) => query.split(' ')[0]), ['config', 'for-each-ref']);
  });

  it('says when submodules go too, the line before the config', async () => {
    const submodules = async (line: string, config = ''): Promise<boolean> => {
      const found = await read(line, fake(config).reads);
      assert.ok(found.kind === 'refs', why(found));
      return found.submodules;
    };
    assert.equal(await submodules('git push origin main'), false);
    assert.equal(await submodules('git push --recurse-submodules=on-demand origin main'), true);
    assert.equal(await submodules('git push --recurse-submodules=check origin main'), false);
    for (const [entries, expected] of [
      ['push.recursesubmodules\non-demand\0', true],
      ['push.recursesubmodules\nonly\0', true],
      ['push.recursesubmodules\ncheck\0', false],
      ['push.recursesubmodules\nno\0', false],
      ['submodule.recurse\ntrue\0', true],
      ['submodule.recurse\0', true],
      ['submodule.recurse\ntrue\0push.recursesubmodules\nno\0', false],
    ] as const) {
      assert.equal(await submodules('git push origin main', entries), expected, entries);
      assert.equal(await submodules('git push --no-recurse-submodules origin main', entries), false, entries);
    }
  });

  it('reads no push to a remote with a program of its own, or by a setting it cannot read', async () => {
    for (const entries of ['remote.origin.vcs\nx\0', 'remote.origin.push\0', 'remote.origin.push\nmain:\0', 'remote.origin.mirror\nodd\0', 'push.followtags\nodd\0', 'push.default\0']) {
      assert.equal((await read('git push origin main', fake(entries).reads)).kind, 'unreadable', entries);
    }
    for (const entries of ['remote.other.vcs\nx\0', 'remote.origin.mirror\n\0']) {
      assert.equal((await read('git push origin main', fake(entries).reads)).kind, 'refs', entries);
    }
  });

  it("gives a reason that holds no ref name and none of git's words", async () => {
    const secret = ['tok', 'en', '123'].join('');
    const silent = (command: string): PushReads => fake('', (args) => (args[0] === command ? { status: 128, stdout: secret } : undefined)).reads;
    const tagged = `${LIST}refs/tags/v1\0${ID}\0tag\0commit\0\n`;
    const noFollow = fake('', (args) => (args[0] !== 'for-each-ref' ? undefined : args.length > 2 ? { status: 128, stdout: secret } : { status: 0, stdout: tagged })).reads;
    const noBranch: PushReads = { ...fake().reads, repo: { branch: () => ({ ok: false, reason: secret }), config: () => ({ kind: 'unset' }) } };
    for (const [line, reads, reason] of [
      ['git push origin main', silent('config'), /could not read its push settings/],
      ['git push origin main', silent('for-each-ref'), /could not list the refs/],
      [`git push origin ${secret}`, silent('rev-parse'), /names no object/],
      [`git push origin main:${secret}:`, fake().reads, /form git refuses/],
      ['git push --follow-tags origin main', noFollow, /could not tell which tags/],
      ['git push origin', noBranch, /could not tell the branch/],
    ] as const) {
      const found = await read(line, reads);
      assert.match(why(found), reason, line);
      assert.doesNotMatch(why(found), new RegExp(secret), line);
    }
  });

  it('asks after many ids in calls a Windows command line can hold', async () => {
    const id = (n: number): string => n.toString(16).padStart(40, '0');
    const rows = Array.from({ length: 450 }, (_, n) => `refs/heads/b${n}\0${id(n)}\0commit\0\0\n`).join('');
    const { reads, asked } = fake('', (args) => (args[0] === 'for-each-ref' && args.length === 2 ? { status: 0, stdout: `${rows}refs/tags/v1\0${ID}\0tag\0commit\0\n` } : undefined));
    const found = await read('git push --all --follow-tags origin', reads);
    assert.ok(found.kind === 'refs' && found.refs.length === 451);
    const merged = asked.filter((query) => query.includes('--merged='));
    assert.equal(merged.length, 3);
    assert.ok(merged.every((query) => query.length < 30_000));
  });
});

import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { AUTHOR, TempRepo } from '../../tools/lib/temp-repo.ts';
import { findGitInvocations, type ConfigValue } from '../push-guard/invocations.ts';
import { parsePush, type PushCommand } from '../push-guard/push.ts';
import { beforePushes, pushDestination, staysPrivate, type GitAnswer, type PushDestination, type PushPlace, type PushReads } from './push-destination.ts';

const CWD = '/w/app';
const SECRET = ['tok', 'en', '123'].join('');
/** An address with a login before its host, joined here so no line of the spec reads as a person's mail address. */
const at = (login: string, rest: string): string => [login, rest].join('@');

const REMOTE = 'https://github.com/acme/web.git';

/** Config for `origin` at {@link REMOTE}, with `more` keys on top. */
function repoOf(more: Readonly<Record<string, string>> = {}, branch: string | undefined = 'feature'): PushReads['repo'] {
  const values: Readonly<Record<string, string>> = { 'remote.origin.url': REMOTE, ...more };
  return {
    branch: () => ({ ok: true, value: branch }),
    config: (_dir, key): ConfigValue => {
      const value = values[key];
      return value === undefined ? { kind: 'unset' } : { kind: 'set', value };
    },
  };
}

interface Fake {
  readonly reads: PushReads;
  /** Each query git was asked, its words joined. */
  readonly asked: string[];
}

/** Git with these push addresses per remote, and these config entries for the address rules. */
function fake(remotes: Readonly<Record<string, string>> = { origin: `${REMOTE}\n` }, rules = '', more: Partial<PushReads> = {}): Fake {
  const asked: string[] = [];
  const git = (_dir: string, args: readonly string[]): GitAnswer => {
    asked.push(args.join(' '));
    if (args[0] === 'config') {
      return { status: rules === '' ? 1 : 0, stdout: rules };
    }
    const urls = remotes[args.at(-1) ?? ''];
    return urls === undefined ? { status: 2, stdout: '' } : { status: 0, stdout: urls };
  };
  return { asked, reads: { git, repo: repoOf(), codeHost: 'github.com', platform: 'linux', ...more } };
}

function pushesOf(line: string, cwd = CWD): PushCommand[] {
  const found = findGitInvocations(line, { cwd, home: '/u', dialect: 'bash', git: { config: () => ({ kind: 'unset' }) } });
  return found.invocations.map(parsePush).filter((push) => push !== undefined);
}

/** Where each push of `line` goes, in order. */
async function destinations(line: string, reads: PushReads = fake().reads, cwd = CWD): Promise<PushDestination[]> {
  const pushes = pushesOf(line, cwd);
  const before = beforePushes(line, { cwd, home: '/u', dialect: 'bash' }, pushes.length);
  assert.equal(before.length, pushes.length, line);
  return Promise.all(
    pushes.map((push, index) => {
      const ahead = before[index];
      assert.ok(ahead !== undefined);
      return pushDestination(push, ahead, reads);
    }),
  );
}

function show(place: PushPlace): string {
  switch (place.kind) {
    case 'repo':
      return place.repo;
    case 'other-host':
      return `other ${place.host}${place.port === undefined ? '' : ` port ${place.port}`} ${place.owner} ${place.name}`;
    case 'local':
      return 'local';
    case 'unplaced':
      return `? ${place.why}`;
  }
}

/** The places of the one push in `line`. */
async function placed(line: string, reads?: PushReads, cwd?: string): Promise<string[]> {
  const [only, ...more] = await destinations(line, reads, cwd);
  assert.ok(only !== undefined && more.length === 0, `one push in: ${line}`);
  return only.places.map(show);
}

const SUBMODULES = '? the push also sends submodules, each to a remote of its own';
/** The one read of the config a push needs. */
const PLACE_QUERY = String.raw`config -z --get-regexp ^(url\..*\.(insteadof|pushinsteadof)|remote\..*\.(url|pushurl|vcs)|push\.recursesubmodules|submodule\.recurse)$`;

/** The place an address gives as a remote's, checked to be the same when the line types it. */
async function placeOfAddress(address: string, platform: typeof process.platform = 'linux'): Promise<string> {
  const cwd = platform === 'win32' ? 'C:/w/app' : CWD;
  const [named] = await placed('git push origin feature', fake({ origin: `${address}\n` }, '', { platform }).reads, cwd);
  const typed = fake({}, '', { platform });
  assert.deepEqual(await placed(`git push '${address}' feature`, typed.reads, cwd), [named], address);
  assert.deepEqual(typed.asked, [PLACE_QUERY], `git is asked for its rules only: ${address}`);
  return named ?? '';
}

describe('pushDestination: each kind of address (#3599 slice 2a, condition 3)', () => {
  it('places an address on the code host itself on its repository', async () => {
    for (const address of [
      'https://github.com/Acme/Web.git',
      'https://github.com/acme/web',
      'https://github.com/acme/web/',
      'https://GitHub.com/acme/web.git',
      `https://${at(SECRET, 'github.com/acme/web.git')}`,
      `https://${at(`x-access:${SECRET}`, 'github.com/acme/web.git')}`,
      `ssh://${at('git', 'github.com/acme/web.git')}`,
      at('git', 'github.com:acme/web.git'),
    ]) {
      assert.equal(await placeOfAddress(address), 'acme/web', address);
    }
  });

  it('takes the code host from its caller', async () => {
    const { reads } = fake({ origin: `https://git.example.com/acme/web\n${REMOTE}\n` }, '', { codeHost: 'git.example.com' });
    assert.deepEqual(await placed('git push origin', reads), ['acme/web', 'other github.com acme web']);
  });

  it('places a plain address on another host there, a host that only looks like the code host included', async () => {
    for (const [address, place] of [
      ['https://git.example.com/acme/web.git', 'other git.example.com acme web'],
      ['https://git.example.com:8443/acme/web', 'other git.example.com port 8443 acme web'],
      [`ssh://${at('git', 'git.example.com:2222/acme/team/web.git')}`, 'other git.example.com port 2222 acme/team web'],
      [at('git', 'git.example.com:acme/web.git'), 'other git.example.com acme web'],
      ['git.example.com:/srv/web.git', 'other git.example.com srv web'],
      ['https://github.com.example.invalid/acme/web', 'other github.com.example.invalid acme web'],
      [at('git', 'github.com.example.invalid:acme/web.git'), 'other github.com.example.invalid acme web'],
      ['https://www.github.com/acme/web', 'other www.github.com acme web'],
    ] as const) {
      assert.equal(await placeOfAddress(address), place, address);
    }
  });

  it('places a path on this host as local, and no share or file address with a host', async () => {
    for (const path of ['/srv/git/web.git', './web.git', '../web', '.', 'file:///srv/git/web.git']) {
      assert.equal(await placeOfAddress(path), 'local', path);
    }
    for (const path of ['C:/git/web.git', 'file:///C:/git/web.git', '../web']) {
      assert.equal(await placeOfAddress(path, 'win32'), 'local', path);
    }
    for (const path of ['//server/git/web.git', '\\\\server\\git\\web.git', 'file://server/git/web.git', 'file:////server/git/web.git']) {
      assert.match(await placeOfAddress(path), /^\? the (?:path is off|file address names)/, path);
      assert.match(await placeOfAddress(path, 'win32'), /^\? the (?:path is off|file address names)/, path);
    }
  });

  it('leaves every other address unplaced, saying why', async () => {
    for (const [address, why] of [
      [at('git', 'work-host:acme/web.git'), /alias of the ssh config/],
      [at('git', 'github.com-work:acme/web.git'), /alias of the ssh config/],
      ['C:/git/web.git', /alias of the ssh config/],
      ['ext::ssh acme/web', /remote helper/],
      ['http://github.com/acme/web', /no https, ssh or file address/],
      ['git://github.com/acme/web', /no https, ssh or file address/],
      [at(at('git', 'github.com'), 'git.example.com:acme/web'), /form the check cannot read/],
      [`https://${at('github.com', 'git.example.com/acme/web')}`, /login of the address looks like a host/],
      [`https://${at('x#', 'github.com/acme/web')}`, /login of the address looks like a host/],
      [`https://${at('x', at('y', 'github.com/acme/web'))}`, /form the check cannot read/],
      ['https://git.example.com\\x/acme/web', /form the check cannot read/],
      ['https://github.com:8443/acme/web', /reaches the code host in a form/],
      [`ssh://${at('git', 'github.com:22/acme/web')}`, /reaches the code host in a form/],
      ['ssh://github.com/acme/web', /reaches the code host in a form/],
      ['https://github.com/acme/team/web', /reaches the code host in a form/],
      ['https://github.com/web', /no plain owner and repository/],
      ['https://github.com/acme/..', /no plain owner and repository/],
      ['https://github.com/acme/w%65b', /no plain owner and repository/],
      ['https://github.com/acme/.git', /no plain owner and repository/],
    ] as const) {
      assert.match(await placeOfAddress(address), why, address);
    }
  });

  it('names no address and no key in any reason', async () => {
    for (const address of [
      at('git', `${SECRET}:acme/web`),
      `https://${at(`github.com:${SECRET}`, 'git.example.com/acme/web')}`,
      `https://${at(SECRET, 'github.com:8443/acme/web')}`,
      `https://${at(SECRET, 'github.com/web')}`,
      `ftp://${at(SECRET, 'git.example.com/acme/web')}`,
      `ext::${SECRET}`,
      `//${SECRET}/web`,
    ]) {
      const place = await placeOfAddress(address);
      assert.match(place, /^\? /, address);
      assert.doesNotMatch(place, /token|github|example|acme|:\/\//, place);
    }
  });
});

describe('pushDestination: which remote the push names', () => {
  it("takes the line's remote, else its --repo value, else the one git picks for the branch", async () => {
    const remotes = { origin: `${REMOTE}\n`, fork: 'https://github.com/me/web\n' };
    assert.deepEqual(await placed('git push fork feature', fake(remotes).reads), ['me/web']);
    assert.deepEqual(await placed('git push --repo=fork', fake(remotes).reads), ['me/web']);
    assert.deepEqual(await placed('git push --repo=fork origin', fake(remotes).reads), ['acme/web']);
    assert.deepEqual(await placed('git push', fake(remotes).reads), ['acme/web']);
    assert.deepEqual(await placed('git push', fake(remotes, '', { repo: repoOf({ 'branch.feature.pushRemote': 'fork' }) }).reads), ['me/web']);
    assert.deepEqual(await placed('git push', fake(remotes, '', { repo: repoOf({ 'remote.pushDefault': 'fork' }, undefined) }).reads), ['me/web']);
  });

  it('gives no git command an address, wherever it stands', async () => {
    const address = `https://${at(SECRET, 'github.com/me/web')}`;
    const fromConfig = fake({}, '', { repo: repoOf({ 'branch.feature.remote': address }) });
    assert.deepEqual(await placed('git push', fromConfig.reads), ['me/web']);
    const fromOption = fake({});
    assert.deepEqual(await placed(`git push --repo=${address}`, fromOption.reads), ['me/web']);
    assert.ok([...fromConfig.asked, ...fromOption.asked].every((query) => query.startsWith('config -z ') && !query.includes(SECRET)));
  });

  it('gives every push address of a remote, one public making the push public (condition 4)', async () => {
    const reads = fake({ origin: 'https://github.com/acme/notes\n/srv/git/notes.git\nhttps://github.com/acme/web\n' }).reads;
    const [found] = await destinations('git push origin', reads);
    assert.deepEqual(found?.places.map(show), ['acme/notes', 'local', 'acme/web']);
    const places = found?.places ?? [];
    assert.equal(staysPrivate(places, (repo) => repo === 'acme/notes'), false);
    assert.equal(staysPrivate(places, () => true), true);
    assert.equal(staysPrivate(places.slice(0, 2), (repo) => repo === 'acme/notes'), true);
    assert.equal(staysPrivate([{ kind: 'unplaced', why: 'x' }], () => true), false);
    assert.equal(staysPrivate([{ kind: 'other-host', host: 'git.example.com', port: undefined, owner: 'acme', name: 'web' }], () => true), false);
    assert.equal(staysPrivate([], () => true), false);
  });

  it('leaves the push unplaced when git gives no answer, passing none of its words on', async () => {
    const silent: PushReads['git'] = () => ({ status: null, stdout: '' });
    assert.deepEqual(await placed('git push nowhere'), ['? git could not tell the address of the remote']);
    assert.deepEqual(await placed('git push origin', fake({}, '', { git: silent }).reads), ['? git could not tell the address of the remote']);
    assert.deepEqual(await placed(`git push ${REMOTE}`, fake({}, '', { git: silent }).reads), ['? git could not tell whether its config rewrites the address']);
    const noBranch: PushReads['repo'] = { ...repoOf(), branch: () => ({ ok: false, reason: SECRET }) };
    const badConfig: PushReads['repo'] = { ...repoOf(), config: () => ({ kind: 'unreadable', reason: SECRET }) };
    for (const repo of [noBranch, badConfig]) {
      assert.deepEqual(await placed('git push', fake({}, '', { repo }).reads), ['? git could not tell which remote the push goes to']);
    }
  });

  it('leaves a remote only known when the line runs unplaced, not a refspec', async () => {
    for (const line of ['git push "$R" feature', 'git push --repo "$R"', 'git push -o $X origin feature', 'git push --receive-pack $X origin feature', 'git push or*']) {
      assert.deepEqual(await placed(line), ['? the remote is only known when the line runs'], line);
    }
    assert.deepEqual(await placed('git push origin "$B"'), ['acme/web']);
    // A word before the remote may be several, whatever follows the remote; one after it moves no remote.
    const words = ['--receive-pack=$X', '--receive-pack $X', '--force-with-lease=$X', '--receive-pack=x*', '-o $X'];
    const before = [...words.map((word) => `git push ${word} origin "$B"`), 'git subtree push -P $X origin main'];
    const behind = [...words.map((word) => `git push origin ${word} "$B"`), 'git push origin "$A" $B', 'git push origin $A --repo "$B"', 'git subtree push -P lib origin "$B"'];
    const read = (lines: readonly string[]): Promise<string[]> => Promise.all(lines.map(async (line) => `${line}: ${(await placed(line)).join()}`));
    assert.deepEqual(await read(before), before.map((line) => `${line}: ? the remote is only known when the line runs`));
    assert.deepEqual(await read(behind), behind.map((line) => `${line}: acme/web`));
    assert.deepEqual(await placed("git push ''"), ['? the line names an empty remote']);
  });

  it('leaves an address a rule would rewrite unplaced for a push command that applies no rules', async () => {
    const { reads } = fake({}, 'url.https://github.com/me/.insteadof\nhttps://github.com/acme/\0');
    assert.deepEqual(await placed(`git push ${REMOTE} main`, reads), ['me/web']);
    assert.deepEqual(await placed(`git subtree push -P lib ${REMOTE} main`, reads), ['me/web']);
    for (const command of ['send-pack', 'http-push']) {
      assert.deepEqual(await placed(`git ${command} ${REMOTE} main`, reads), ['? the config rewrites the address, but not for this push command'], command);
      assert.deepEqual(await placed(`git ${command} https://github.com/other/web main`, reads), ['other/web'], command);
    }
  });

  it('adds an unplaced one when the push sends submodules too', async () => {
    assert.deepEqual(await placed('git push --recurse-submodules=on-demand origin'), ['acme/web', SUBMODULES]);
    assert.deepEqual(await placed('git push --recurse-submodules=check origin'), ['acme/web']);
    assert.deepEqual(await placed('git push --no-recurse-submodules origin'), ['acme/web']);
  });

  it('adds it for the config too when the line has no such option, for a push command that reads the config', async () => {
    const { reads } = fake(undefined, 'submodule.recurse\ntrue\0');
    for (const line of ['git push origin', `git push ${REMOTE}`, 'git subtree push -P lib origin main']) {
      assert.deepEqual(await placed(line, reads), ['acme/web', SUBMODULES], line);
    }
    for (const line of ['git push --no-recurse-submodules origin', 'git push --recurse-submodules=check origin', `git send-pack ${REMOTE} main`, `git http-push ${REMOTE} main`]) {
      assert.deepEqual(await placed(line, reads), ['acme/web'], line);
    }
    assert.deepEqual(await placed('git push --recurse-submodules=on-demand origin', reads), ['acme/web', SUBMODULES], 'once');
  });

  it('leaves the push unplaced when git cannot read the config, and asks for it once', async () => {
    const { reads, asked } = fake();
    assert.deepEqual(await placed('git push origin', reads), ['acme/web']);
    assert.deepEqual(asked, [PLACE_QUERY, 'remote get-url --push --all --end-of-options origin']);
    const git: PushReads['git'] = (dir, args) => (args[0] === 'config' ? { status: 128, stdout: SECRET } : reads.git(dir, args));
    assert.deepEqual(await placed('git push origin', { ...reads, git }), ['? git could not tell whether the remote names a program of its own']);
  });

  it('asks git nothing in a folder it cannot name or off this host', async () => {
    for (const [line, platform, why] of [
      ['cd "$D" && git push origin', 'linux', /folder it runs in is only known/],
      // A share is on no drive of a Windows host under the path rules of every host the spec runs on.
      ['cd //server/share/app && git push origin', 'win32', /off this host's drives/],
    ] as const) {
      const { reads, asked } = fake(undefined, '', { platform });
      assert.match((await placed(line, reads)).join(), why, line);
      assert.deepEqual(asked, [], line);
    }
  });
});

describe('beforePushes: what the line does ahead of the push (condition 5)', () => {
  const MAY_MOVE = '? an earlier command on the line may change where git pushes';

  it('leaves the push unplaced after a command that may change where it goes, and not before one', async () => {
    for (const command of [
      'git remote set-url origin x',
      'git -C /w/app remote add y z',
      'git config remote.origin.url x',
      'git clone x y',
      'git init',
      'git some-alias',
      'git $X origin',
      '$G remote add y z',
      'export GIT_COMMON_DIR=/x',
      'export HOME=/x',
      'XDG_CONFIG_HOME=/x git fetch',
    ]) {
      assert.deepEqual(await placed(`${command} && git push origin feature`), [MAY_MOVE], command);
      assert.deepEqual(await placed(`git push origin feature && ${command}`), ['acme/web'], command);
    }
    assert.deepEqual(await placed('HOME=/x git push origin feature'), [MAY_MOVE]);
  });

  it('places a push as usual after a command that only shows remotes or config, unless the line also moves the config', async () => {
    for (const command of ['git remote -v', 'git remote get-url origin', 'git config --get user.name', 'git config user.email']) {
      assert.deepEqual(await placed(`${command} && git push origin feature`), ['acme/web'], command);
      assert.deepEqual(await placed(`export HOME=/x; ${command}; git push origin feature`), [MAY_MOVE], command);
      assert.deepEqual(await placed(`${command}; git remote set-url origin x; git push origin feature`), [MAY_MOVE], command);
    }
  });

  it('leaves a push that brings git config of its own unplaced', async () => {
    for (const line of ['git -c remote.origin.url=x push origin', 'export GIT_CONFIG_COUNT=1; git push origin']) {
      assert.match((await placed(line)).join(), /^\? (?:the line sets git config for the push|an earlier command)/, line);
    }
  });

  it('places a push after a commit, an add or a tag as usual, whatever their words', async () => {
    for (const line of ['git commit -m "$M" && git push origin', 'git add config remote && git commit -m init && git push', 'git tag "v$V" && git push origin --tags', 'git push origin config']) {
      assert.deepEqual(await placed(line), ['acme/web'], line);
    }
  });

  it('reads each push of a line by what comes before it', async () => {
    const found = await destinations('git push origin a; git remote set-url origin x; git push origin b');
    assert.deepEqual(found.map(({ places }) => places.map(show)), [['acme/web'], [MAY_MOVE]]);
  });

  it('counts all the line does when it cannot tell which push comes when', () => {
    const line = 'git push origin a; git remote set-url origin x';
    const context = { cwd: CWD, home: '/u', dialect: 'bash' } as const;
    assert.deepEqual(beforePushes(line, context, 1).map(({ placing }) => placing), [false]);
    assert.deepEqual(beforePushes(line, context, 2).map(({ placing }) => placing), [true, true]);
    assert.deepEqual(beforePushes(line, context, 0), []);
  });

  it('leaves a push that names no remote unplaced after a change of branch, and one that names it placed', async () => {
    for (const command of ['git checkout other', 'git switch -c new', 'git stash branch new', 'git branch -u fork/x', 'git push -u fork x', 'gh pr checkout 7']) {
      const last = (line: string): Promise<string[]> => destinations(line).then((found) => found.at(-1)?.places.map(show) ?? []);
      assert.deepEqual(await last(`${command} && git push`), ['? an earlier command on the line may change the branch, which picks the remote'], command);
      assert.deepEqual(await last(`${command} && git push origin`), ['acme/web'], command);
    }
    for (const command of ['git branch --show-current', 'git stash', 'git stash push -m branch']) {
      assert.deepEqual(await placed(`${command} && git push`), ['acme/web'], command);
    }
  });

  it('reads the options that change the branch among other letters and shortened, as git takes them', async () => {
    const last = async (line: string): Promise<string | undefined> => (await destinations(line)).at(-1)?.places.map(show).join();
    for (const command of [
      ...['git push -fu fork x', 'git push -uf fork x', 'git push --set-up fork x', 'git push --set-upstream fork x'],
      ...['git branch -fm new', 'git branch -qM new', 'git branch -ufork/x', 'git branch --mov new', 'git branch --unset', 'git branch --set-upstream-t=fork/x', 'git branch --set-upstream-to fork/x'],
      ...['git pull --set-up fork x', 'git fetch --set-upstream fork x'],
      ...['gh pr merge 7 --delete-branch', 'gh pr merge -d', 'gh pr merge 7 -sd', 'gh pr merge -ds 7', 'gh pr merge --delete-branch=true'],
    ]) {
      assert.equal(await last(`${command}; git push`), '? an earlier command on the line may change the branch, which picks the remote', command);
      assert.equal(await last(`${command}; git push origin`), 'acme/web', command);
    }
    for (const command of [
      ...['git push -f fork x', 'git push -ou fork x', 'git push -fou fork x', 'git push --signed fork x', 'git branch --merged', 'git branch -vv', 'git fetch -u', 'git fetch -u fork x'],
      ...['gh pr merge 7 --squash', 'gh pr merge 7 -s', 'gh pr merge 7 -tdone', 'gh pr merge 7 -sbdone', 'gh pr merge --delete-branch=false', 'gh pr merge -sd=false', 'gh pr view -d'],
    ]) {
      assert.equal(await last(`${command}; git push`), 'acme/web', command);
    }
  });

  it('counts all the line does for a push in a loop, a function or a trap handler, and only what comes before any other', async () => {
    const first = async (line: string): Promise<string | undefined> => (await destinations(line))[0]?.places.map(show).join();
    const change = 'git remote set-url origin x';
    for (const line of [
      `for b in a b; do git push origin $b; ${change}; done`,
      `while git push origin a; do ${change}; done`,
      `until git push origin a; do ${change}; done`,
      `select b in a b; do git push origin a; ${change}; done`,
      `for b in a b; do for c in a b; do git push origin a; done; ${change}; done`,
      `f() { git push origin a; }; ${change}; f`,
      `function f { git push origin a; }; ${change}; f`,
      `trap 'git push origin a' EXIT; ${change}`,
      `bash -c 'while :; do git push origin a; ${change}; done'`,
      `f() { ${change}; }; f; git push origin a`,
      `f() { ${change}; }; git push origin a; f`,
      `trap '${change}' DEBUG; git push origin a`,
    ]) {
      assert.equal(await first(line), MAY_MOVE, line);
    }
    for (const line of [
      `git push origin a; f() { ${change}; }; f`,
      `git push origin a; trap '${change}' DEBUG; :`,
      `git push origin a; for b in a b; do ${change}; done`,
      `for b in a b; do :; done; git push origin a; ${change}`,
      'for b in a b; do git push origin $b; done',
    ]) {
      assert.equal(await first(line), 'acme/web', line);
    }
    const [push] = await destinations('for b in a b; do git push origin $b; git commit -m x; done');
    assert.equal(push?.textUnread, true, 'its text too');
  });

  it('marks the text of a push after a program that makes commits, not its place', async () => {
    const read = async (line: string): Promise<unknown> => (await destinations(line)).map(({ places, textUnread }) => [places.map(show).join(), textUnread]);
    for (const command of ['npm version patch', 'npm --prefix sub version patch', 'gh pr checkout 7', 'gh -R acme/web pr checkout 7', 'gh pr merge 7 -sd', 'npx standard-version', 'cargo release']) {
      assert.deepEqual(await read(`${command} && git push origin`), [['acme/web', true]], command);
      assert.deepEqual(await read(`git push origin && ${command}`), [['acme/web', false]], command);
    }
    for (const command of ['npm view web version', 'npm test', 'gh pr view 7', 'gh pr merge 7 -s']) {
      assert.deepEqual(await read(`${command} && git push origin`), [['acme/web', false]], command);
    }
  });

  it('marks the text of a push after a git command that may make an object or move a ref, not after one that reads', async () => {
    const marked = async (command: string): Promise<boolean[]> => {
      const found = [...(await destinations(`${command}; git push origin x`)), ...(await destinations(`git push origin x; ${command}`))];
      assert.deepEqual(new Set(found.flatMap(({ places }) => places.map(show))), new Set(['acme/web']), command);
      return found.map(({ textUnread }) => textUnread);
    };
    const moving = [
      ...['commit -m x', 'merge x', 'rebase x', 'am x', 'cherry-pick x', 'revert x', 'reset --soft x', 'tag v1', 'tag -a v1 -m list', 'branch x', 'branch -D x', 'branch -rd x', 'branch -v x'],
      ...['checkout x', 'switch x', 'pull', 'fetch', 'update-ref x y', 'notes add -m x', 'stash', 'stash pop', 'subtree split -P x', 'filter-branch', 'replace x y', 'branch "$X"', 'branch -l $X', '-C /w/app commit -m x'],
    ];
    const reading = [
      ...['status', 'add .', 'log', 'diff', 'rev-parse HEAD', 'branch', 'branch -vv', 'branch --show-current', 'branch -a --sort=x', 'branch --list x', 'branch --merged main'],
      ...['tag', 'tag -l "v*"', 'tag -n3', 'tag --points-at HEAD', 'stash list', 'notes', 'notes show x'],
    ];
    for (const words of moving) {
      assert.deepEqual(await marked(`git ${words}`), [true, false], words);
    }
    for (const words of reading) {
      assert.deepEqual(await marked(`git ${words}`), [false, false], words);
    }
  });
});

describe('pushDestination with git itself', () => {
  const repo = new TempRepo('push-destination').init();
  after(() => repo.remove());
  const answer = (dir: string, args: readonly string[]): GitAnswer => {
    const run = spawnSync('git', args, { cwd: dir, env: repo.env, encoding: 'utf8' });
    return { status: run.status, stdout: run.stdout };
  };
  const reads: PushReads = { git: answer, repo: repoOf(), codeHost: 'github.com', platform: 'linux' };
  const global = repo.env['GIT_CONFIG_GLOBAL'] ?? '';

  it("answers for a typed address as get-url does for the same address of a remote, over git's address rules", async () => {
    const address = 'https://a.example.com/acme/web';
    const cases: readonly (readonly (readonly [base: string, rule: string, prefix: string])[])[] = [
      [],
      [['https://b.example.com/', 'insteadOf', 'https://a.example.com/']],
      [['https://b.example.com/', 'pushInsteadOf', 'https://a.example.com/']],
      [['https://b.example.com/', 'insteadOf', 'https://a.example.com/acme/'], ['https://c.example.com/x/', 'pushInsteadOf', 'https://a.example.com/']],
      [['https://b.example.com/x/', 'insteadOf', 'https://a.example.com/acme/'], ['https://c.example.com/', 'insteadOf', 'https://a.example.com/']],
      [['https://c.example.com/', 'pushInsteadOf', 'https://a.example.com/'], ['https://b.example.com/x/', 'pushInsteadOf', 'https://a.example.com/acme/']],
      [['https://b.example.com/', 'insteadOf', 'https://a.example.com/'], ['https://c.example.com/', 'insteadOf', 'https://a.example.com/']],
      [['https://b.example.com/', 'insteadOf', 'other:'], ['https://c.example.com/', 'insteadOf', 'https://a.example.com/'], ['https://b.example.com/', 'insteadOf', 'https://a.example.com/']],
      [['/srv/git/', 'pushInsteadOf', 'https://a.example.com/']],
      [['https://b.example.com/', 'insteadOf', 'https://other.example.com/']],
    ];
    const seen = new Set<string>();
    repo.git('remote', 'add', 'same', address);
    for (const rules of cases) {
      rules.forEach(([base, rule, prefix]) => repo.git('config', '--add', `url.${base}.${rule}`, prefix));
      const named = await placed('git push same feature', reads, repo.dir);
      assert.deepEqual(await placed(`git push ${address} feature`, reads, repo.dir), named, JSON.stringify(rules));
      named.forEach((place) => seen.add(place));
      new Set(rules.map(([base]) => base)).forEach((base) => repo.git('config', '--remove-section', `url.${base}`));
    }
    assert.deepEqual([...seen].sort(), ['local', 'other a.example.com acme web', 'other b.example.com acme web', 'other b.example.com x web', 'other c.example.com x/acme web']);
  });

  it('reads the push addresses of a remote, several of them included', async () => {
    repo.git('remote', 'add', 'many', REMOTE);
    repo.git('config', '--add', 'remote.many.pushurl', 'https://github.com/acme/one');
    repo.git('config', '--add', 'remote.many.pushurl', 'https://github.com/acme/two');
    assert.deepEqual(await placed('git push many', reads, repo.dir), ['acme/one', 'acme/two']);
  });

  it('leaves a remote only the global config names unplaced, and an address that is a remote by name', async () => {
    const set = spawnSync('git', ['config', '--file', global, 'remote.shared.url', REMOTE], { cwd: repo.dir, env: repo.env });
    assert.equal(set.status, 0);
    assert.deepEqual(await placed('git push shared', reads, repo.dir), ['? git could not tell the address of the remote']);
    repo.git('config', 'remote.team/web.url', REMOTE);
    assert.deepEqual(await placed('git push team/web', reads, repo.dir), ['? a remote of the repository has the address as its name']);
  });

  it('leaves a push unplaced when the config names a program that does the push to the remote', async () => {
    repo.git('remote', 'add', 'odd', REMOTE);
    assert.deepEqual(await placed('git push odd', reads, repo.dir), ['acme/web']);
    repo.git('config', 'remote.odd.vcs', SECRET);
    assert.deepEqual(await placed('git push odd', reads, repo.dir), ['? a program of its own does the push to the remote']);
    repo.git('config', 'remote.odd/web.vcs', SECRET);
    assert.deepEqual(await placed('git push odd/web', reads, repo.dir), ['? a remote of the repository has the address as its name']);
    assert.deepEqual(await placed(`git push ${REMOTE}`, reads, repo.dir), ['acme/web'], 'the program of another remote');
  });

  it('adds the submodules when the config has git send them, as git itself reads both keys', async () => {
    const outer = new TempRepo('push-submodules').init();
    try {
      // git looks for changed submodules only in a commit that has a parent.
      outer.git('commit', '-q', '--allow-empty', '-m', 'root');
      outer.git('init', '-q', 'sub');
      outer.git('-C', 'sub', 'config', 'user.name', AUTHOR.name);
      outer.git('-C', 'sub', 'config', 'user.email', AUTHOR.email);
      outer.git('-C', 'sub', 'commit', '-q', '--allow-empty', '-m', 'one');
      outer.git('-C', 'sub', 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      outer.git('-C', 'sub', 'commit', '-q', '--allow-empty', '-m', 'two');
      outer.git('add', 'sub');
      outer.git('commit', '-q', '-m', 'one');
      outer.git('init', '-q', '--bare', '../outside/web.git');
      const cases: readonly (readonly [sends: 'sends' | 'keeps' | 'stops', ...settings: string[]])[] = [
        ['keeps'],
        ['sends', 'push.recurseSubmodules=on-demand'],
        ['sends', 'push.recurseSubmodules=only'],
        ['keeps', 'push.recurseSubmodules=no'],
        ['keeps', 'push.recurseSubmodules=false'],
        ['keeps', 'push.recurseSubmodules=off'],
        ['keeps', 'push.recurseSubmodules='],
        ['keeps', 'push.recurseSubmodules=check'],
        ['stops', 'push.recurseSubmodules=true'],
        ['stops', 'push.recurseSubmodules'],
        ['sends', 'submodule.recurse=true'],
        ['sends', 'submodule.recurse'],
        ['keeps', 'submodule.recurse=off'],
        ['keeps', 'submodule.recurse=true', 'push.recurseSubmodules=no'],
        ['sends', 'push.recurseSubmodules=no', 'submodule.recurse=true'],
      ];
      for (const [sends, ...settings] of cases) {
        const set = settings.flatMap((setting) => ['-c', setting]);
        const run = spawnSync('git', [...set, 'push', '--dry-run', '../outside/web.git', 'HEAD:refs/heads/main'], { cwd: outer.dir, env: { ...outer.env, LC_ALL: 'C' }, encoding: 'utf8' });
        const did = run.stderr.includes("Pushing submodule 'sub'") ? 'sends' : run.stderr.includes('bad push.recursesubmodules argument') ? 'stops' : 'keeps';
        assert.equal(did, sends, `git with ${settings.join(' ')}: ${run.stderr}`);
        const git: PushReads['git'] = (dir, args) => answer(dir, [...set, ...args]);
        const expected = sends === 'keeps' ? ['local'] : ['local', SUBMODULES];
        assert.deepEqual(await placed('git push ../outside/web.git HEAD:refs/heads/main', { ...reads, git }, outer.dir), expected, settings.join(' '));
      }
    } finally {
      outer.remove();
    }
  });

  it('leaves a typed address unplaced when a rule of the config has no value', async () => {
    const broken = repo.write('.git/broken', '[url "https://b.example.com/"]\n\tinsteadOf\n');
    const git: PushReads['git'] = (dir, args) => (args[0] === 'config' ? answer(dir, ['config', '--file', broken, ...args.slice(1)]) : answer(dir, args));
    assert.deepEqual(await placed(`git push ${REMOTE}`, { ...reads, git }, repo.dir), ['? the git config holds an address rule with no value']);
  });
});

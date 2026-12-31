import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { AUTHOR, TempRepo } from '../../tools/lib/temp-repo.ts';
import { findGitInvocations, GIT_BUILTINS, type ConfigValue } from '../push-guard/invocations.ts';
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
  const before = beforePushes(line, { cwd, home: '/u', dialect: 'bash' }, pushes);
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

const SUBMODULES = '? the push may also reach repositories the line does not name';
/** The one read of the config a push needs. */
const PLACE_QUERY = String.raw`config -z --get-regexp ^(url\..*\.(insteadof|pushinsteadof)|remote\..*\.(url|pushurl|vcs|receivepack)|push\.recursesubmodules|submodule\.recurse)$`;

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
      'export HOMEDRIVE=X:',
      'HOMEPATH=/x git fetch',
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

  it('leaves a push that names no remote unplaced after one that may set the remote of the branch', async () => {
    const last = async (line: string, more: Readonly<Record<string, string>>): Promise<string | undefined> =>
      (await destinations(line, fake(undefined, '', { repo: repoOf(more) }).reads)).at(-1)?.places.map(show).join();
    const set = { 'push.autosetupremote': 'true' };
    const doubt = '? an earlier push on the line may set the remote of the branch';
    for (const earlier of ['git push fork', 'git push --follow-tags fork', 'git push "$R"', 'git push fork $B', 'git push fork; git push']) {
      assert.equal(await last(`${earlier}; git push`, set), doubt, earlier);
      assert.equal(await last(`${earlier}; git push origin`, set), 'acme/web', earlier);
      assert.equal(await last(`${earlier}; git push`, {}), 'acme/web', earlier);
      assert.equal(await last(`${earlier}; git push`, { 'push.autosetupremote': 'false' }), 'acme/web', earlier);
    }
    assert.equal(await last('git -c push.autoSetupRemote=true push fork; git push', {}), doubt);
    assert.equal(await last(`${'git push origin x; '.repeat(5)}git push`, set), doubt);
    for (const earlier of ['git push', 'git push fork x', 'git push fork --tags', 'git push fork --all', 'git push --dry-run fork', 'git push fork -d x']) {
      assert.equal(await last(`${earlier}; git push`, set), 'acme/web', earlier);
    }
  });

  it('leaves a push that brings git config of its own unplaced', async () => {
    for (const line of ['git -c remote.origin.url=x push origin', 'export GIT_CONFIG_COUNT=1; git push origin']) {
      assert.match((await placed(line)).join(), /^\? (?:the line sets git config for the push|an earlier command)/, line);
    }
  });

  it('is not placed after a gh command that changes a remote or who may read a repository', async () => {
    for (const command of [
      ...['gh repo edit --visibility public', 'gh repo edit acme/web --visibility=public --accept-visibility-change-consequences', 'gh repo edit $ARGS', 'gh repo rename new --yes'],
      ...['gh repo fork --remote', 'gh -R acme/web repo fork', 'gh repo create acme/x --source . --remote y', 'gh repo new acme/x'],
    ]) {
      assert.deepEqual(await placed(`${command}; git push origin x`), [MAY_MOVE], command);
      assert.deepEqual(await placed(`git push origin x; ${command}`), ['acme/web'], command);
    }
    for (const command of ['gh repo edit --description x', 'gh repo view', 'gh repo list', 'gh pr create --title "gh repo rename"', 'gh pr edit 7 --title x']) {
      assert.deepEqual(await placed(`${command}; git push origin x`), ['acme/web'], command);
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
    const pushes = pushesOf(line);
    assert.deepEqual(beforePushes(line, context, pushes).map(({ placing }) => placing), [false]);
    assert.deepEqual(beforePushes(line, context, [...pushes, ...pushes]).map(({ placing }) => placing), [true, true]);
    assert.deepEqual(beforePushes(line, context, []), []);
  });

  /** The places and the text mark of each push of `line`. */
  const read = async (line: string, reads?: PushReads): Promise<unknown> => (await destinations(line, reads)).map(({ places, textUnread }) => [places.map(show).join(), textUnread]);

  it('counts all the line does for a push that may run later than it stands', async () => {
    for (const late of [
      ...['f() { git push origin x; }', 'function f { git push origin x; }', 'function f() { git push origin x; }', "trap 'git push origin x' EXIT", 'coproc git push origin x'],
      ...['git push origin x &', '{ git push origin x; } &', '( git push origin x ) &', 'sleep 1 && git push origin x &', 'if a; then git push origin x; fi &', "bash -c 'git push origin x' &"],
    ]) {
      const then = (command: string): string => `${late}${late.endsWith('&') ? ' ' : '; '}${command}`;
      assert.deepEqual(await read(then('git remote add y z')), [[MAY_MOVE, false]], late);
      assert.deepEqual(await read(then('git commit -m x')), [['acme/web', true]], late);
      assert.deepEqual(await read(late), [['acme/web', false]], late);
    }
    for (const line of ['f() { npm test; }; git push origin x; git remote add y z', 'npm run build & git push origin x; git remote add y z', 'git push origin x && git remote add y z']) {
      assert.deepEqual(await read(line), [['acme/web', false]], line);
    }
  });

  it('is not placed after a command that may write a file of git config, or whose commands cannot be read', async () => {
    for (const command of [
      ...['echo x >> .git/config', `printf x > ${'~'}/.gitconfig`, 'sed -i s/a/b/ .git/config', `cp x ${'~'}/.config/git/config`, 'mv x .git/config.worktree', 'x | tee -a .git/config', 'cd .git && cp x config'],
      ...['source ./x.sh', '. ./x.sh', 'eval "$X"'],
    ]) {
      assert.deepEqual(await placed(`${command}; git push origin x`), [MAY_MOVE], command);
    }
    for (const command of ['cat .git/config', 'grep url .git/config 2>/dev/null', 'cp x src/config.ts', 'echo x > config.json', 'bash x.sh', "eval 'npm test'"]) {
      assert.deepEqual(await placed(`${command}; git push origin x`), ['acme/web'], command);
    }
  });

  it("is not placed after a script the line's own shell runs, in each shell", async () => {
    for (const [dialect, script, other] of [
      ['bash', '. ./env.sh', 'bash ./env.sh'],
      ['powershell', String.raw`. .\env.ps1`, String.raw`pwsh -File .\env.ps1`],
      ['cmd', 'call env.bat', 'pwsh -File env.ps1'],
    ] as const) {
      const [push] = pushesOf('git push origin x');
      assert.ok(push !== undefined);
      const placeAfter = async (command: string): Promise<string[]> => {
        const join = dialect === 'cmd' ? '&' : ';';
        const [before] = beforePushes(`${command} ${join} git push origin x`, { cwd: CWD, home: '/u', dialect }, [push]);
        assert.ok(before !== undefined);
        return (await pushDestination(push, before, fake().reads)).places.map(show);
      };
      assert.deepEqual(await placeAfter(script), [MAY_MOVE], script);
      assert.deepEqual(await placeAfter(other), ['acme/web'], other);
    }
  });

  it('marks the text of a push after a write to a file of the git folder, its place too', async () => {
    for (const command of ['cp x .git/HEAD', 'echo x > .git/refs/heads/x', 'sed -i s/a/b/ .git/packed-refs', 'cd .git && cp x HEAD']) {
      assert.deepEqual(await read(`${command}; git push origin x`), [[MAY_MOVE, true]], command);
    }
    for (const command of ['cat .git/HEAD', 'cp x .gitignore', 'cp x .github/a.yml']) {
      assert.deepEqual(await read(`${command}; git push origin x`), [['acme/web', false]], command);
    }
  });

  it("is not placed when another user's or another system's git config says where it goes", async () => {
    for (const line of ['sudo git push origin x', 'sudo -u bob git push origin x', 'doas git push origin x', "su bob -c 'git push origin x'", 'runuser -u bob git push origin x', "sudo bash -c 'git push origin x'"]) {
      assert.match((await placed(line)).join(), /^\? another user's or another system's git config/, line);
    }
    for (const launcher of ['wsl', 'wsl -d Debian', 'chroot /srv/root', 'nsenter -t 1 -m', 'setpriv --reuid=1000', 'systemd-run --same-dir', 'systemd-run --user --same-dir --uid=1000', 'unshare --root=/srv/root', 'unshare -R /srv/root', 'unshare -n --setuid 1000', 'unshare -S 1000', 'unshare --clear-env']) {
      assert.match((await placed(`${launcher} git push origin x`)).join(), /^\? another user's or another system's git config/, launcher);
    }
    for (const line of ['sudo apt update; git push origin x', 'wsl ls; git push origin x', 'setpriv --nnp git push origin x', 'unshare -n git push origin x', 'systemd-run --user --same-dir git push origin x']) {
      assert.deepEqual(await placed(line), ['acme/web'], line);
    }
  });

  it('counts what stands behind a push in its pipeline, and nothing after it', async () => {
    const first = async (line: string): Promise<string | undefined> => (await destinations(line))[0]?.places.map(show).join();
    const change = 'git remote set-url origin x';
    for (const line of [
      ...[`git push origin a | ${change}`, `git push origin a 2>&1 | tee log | ${change}`, `git push origin a | bash -c '${change}'`, `git push origin a | xargs ${change}`],
      ...[`git push origin a | while read l; do ${change}; done`, `bash -c 'git push origin a' | ${change}`, `diff <(git push origin a) <(${change})`, `${change} | git push origin a`],
      ...[`git push origin a | { true; ${change}; }`, `git push origin a | (true; ${change})`, `git push origin a | cat | { true; ${change}; }`, `git push origin a | if true; then ${change}; fi`],
      ...[`git push origin a | tail -n "$(${change}; echo 3)"`, `bash -c 'git push origin a' | { true; ${change}; }`],
      `git push origin a ${'| cat '.repeat(9)}| ${change}`,
    ]) {
      assert.equal(await first(line), MAY_MOVE, line);
    }
    for (const line of [
      ...['git push origin a 2>&1 | tee log', 'git push origin a | cat', 'git push origin a |& tail -3', 'git push origin a > >(tee log)', 'git push origin a | while read l; do echo "$l"; done'],
      ...['git push origin a | { true; cat; }', 'git push origin a | (true; cat)', 'git push origin a | tail -n "$(echo 3)"'],
      ...[`git push origin a 2>&1 | tail -3; ${change}`, `git push origin a | cat && ${change}`, `git push origin a || ${change}`, `out=$(git push origin a | cat); ${change}`],
      `git push origin a ${'| cat '.repeat(12)}`,
    ]) {
      assert.equal(await first(line), 'acme/web', line);
    }
  });

  it('marks the text of a push after one that may go into a folder', async () => {
    const reads = fake({ origin: `${REMOTE}\n`, folder: '/srv/git/web.git\n' }).reads;
    for (const earlier of ['git push . HEAD:release', 'git push folder x', 'git push nowhere x', 'git push "$R" x', 'git push origin a; git push . b']) {
      const found = await destinations(`${earlier}; git push origin x`, reads);
      assert.equal(found.at(-1)?.textUnread, true, earlier);
      assert.equal(found[0]?.textUnread, false, earlier);
    }
    for (const earlier of ['git push origin a', 'git push --dry-run . HEAD:release']) {
      assert.equal((await destinations(`${earlier}; git push origin x`, reads)).at(-1)?.textUnread, false, earlier);
    }
    const many = await destinations(Array.from({ length: 6 }, () => 'git push origin x').join('; '), reads);
    assert.deepEqual(many.map(({ textUnread }) => textUnread), [false, false, false, false, false, true]);
  });

  it('marks the text of a push after a git word that is no command of git itself', async () => {
    for (const command of ['git ci', 'git -C sub ci -m x', 'git $X']) {
      assert.deepEqual(await read(`${command}; git push origin x`), [[MAY_MOVE, true]], command);
    }
    assert.deepEqual(await read('git --version; git push origin x'), [['acme/web', false]]);
  });

  it('marks the text of a push after a change of remotes that fetches', async () => {
    for (const command of ['git remote update', 'git remote add -f y z', 'git remote add --fetch y z']) {
      assert.deepEqual(await read(`${command}; git push origin x`), [[MAY_MOVE, true]], command);
    }
    assert.deepEqual(await read('git remote add y z; git push origin x'), [[MAY_MOVE, false]]);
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

  it('counts all the line does for a push its launcher may run again or not wait for, not for one it runs once and waits for', async () => {
    const change = 'git remote set-url origin x';
    const expectPlaced = async (launchers: readonly string[], after: string, place: string): Promise<void> => {
      const found = await Promise.all(launchers.map(async (launcher) => [launcher, ...(await placed(`${launcher} git push origin a; ${after}`))]));
      assert.deepEqual(found, launchers.map((launcher) => [launcher, place]));
    };
    const again = ['x | xargs -I{}', 'x | entr', 'setsid', 'systemd-run --user --same-dir', 'teamrig queue --what x --detach --', 'npm exec --workspaces --', 'pnpm -r exec'];
    await expectPlaced(['nohup', 'timeout 60', 'env X=1', 'time', 'teamrig queue --what x --', 'npm exec --', 'pnpm exec'], change, 'acme/web');
    await expectPlaced(again, 'echo done', 'acme/web');
    await expectPlaced(again, change, MAY_MOVE);
    for (const launched of ["x | xargs -n1 sh -c 'git push origin a'", "find . -exec sh -c 'git push origin a' \\;"]) {
      assert.deepEqual(await placed(`${launched}; ${change}`), [MAY_MOVE], launched);
      assert.deepEqual(await placed(`${launched}; echo done`), ['acme/web'], launched);
    }
    // cmd's `start` does not wait for what it starts.
    const started = (after: string): boolean | undefined =>
      beforePushes(`start git push origin a & ${after}`, { cwd: CWD, home: '/u', dialect: 'cmd' }, pushesOf('git push origin a'))[0]?.placing;
    assert.deepEqual([started(change), started('echo done')], [true, false]);
  });

  it('marks the text of a push after a program that makes commits, not its place', async () => {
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
      ...['fast-import', 'citool', 'gui', 'svn dcommit', 'p4 submit', 'quiltimport', 'worktree add ../x'],
    ];
    const reading = [
      ...['status', 'add .', 'log', 'diff', 'rev-parse HEAD', 'branch', 'branch -vv', 'branch --show-current', 'branch -a --sort=x', 'branch --list x', 'branch --merged main'],
      ...['tag', 'tag -l "v*"', 'tag -n3', 'tag --points-at HEAD', 'stash list', 'notes', 'notes show x'],
      ...['worktree list', 'worktree prune'],
    ];
    for (const words of moving) {
      assert.deepEqual(await marked(`git ${words}`), [true, false], words);
    }
    for (const words of reading) {
      assert.deepEqual(await marked(`git ${words}`), [false, false], words);
    }
  });

  it("counts every command of git itself that is not known to move no ref, and knows each of them", async () => {
    const still = [
      ...['add', 'annotate', 'apply', 'archive', 'backfill', 'blame', 'bugreport', 'bundle', 'cat-file', 'check-attr', 'check-ignore', 'check-mailmap', 'check-ref-format'],
      ...['checkout-index', 'cherry', 'clean', 'clone', 'column', 'commit-graph', 'commit-tree', 'config', 'count-objects', 'credential', 'describe', 'diagnose', 'diff'],
      ...['diff-files', 'diff-index', 'diff-tree', 'fast-export', 'fetch-pack', 'fmt-merge-msg', 'for-each-ref', 'format-patch', 'fsck', 'gc', 'get-tar-commit-id', 'grep'],
      ...['hash-object', 'imap-send', 'index-pack', 'interpret-trailers', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'mailinfo', 'mailsplit', 'merge-base', 'merge-file'],
      ...['merge-tree', 'mktag', 'mktree', 'multi-pack-index', 'mv', 'name-rev', 'pack-objects', 'pack-redundant', 'pack-refs', 'patch-id', 'prune', 'prune-packed'],
      ...['range-diff', 'read-tree', 'repack', 'request-pull', 'rerere', 'restore', 'rev-list', 'rev-parse', 'rm', 'send-email', 'shortlog', 'show', 'show-branch'],
      ...['show-index', 'show-ref', 'sparse-checkout', 'stage', 'status', 'stripspace', 'unpack-file', 'unpack-objects', 'update-index', 'update-server-info'],
      ...['upload-archive', 'upload-pack', 'var', 'verify-commit', 'verify-pack', 'verify-tag', 'version', 'whatchanged', 'write-tree'],
    ];
    const counted = [
      ...['am', 'bisect', 'checkout', 'cherry-pick', 'citool', 'commit', 'cvsexportcommit', 'cvsimport', 'cvsserver', 'daemon', 'difftool', 'fast-import', 'fetch'],
      ...['filter-branch', 'for-each-repo', 'gitk', 'gui', 'help', 'hook', 'http-backend', 'http-fetch', 'init', 'instaweb', 'maintenance', 'merge', 'merge-index'],
      ...['mergetool', 'p4', 'pull', 'quiltimport', 'rebase', 'receive-pack', 'replace', 'replay', 'reset', 'revert', 'scalar', 'subtree', 'svn', 'switch'],
      ...['symbolic-ref', 'update-ref'],
    ];
    const byWords = ['branch', 'notes', 'reflog', 'refs', 'remote', 'stash', 'submodule', 'tag', 'worktree'];
    const pushes = ['push', 'send-pack', 'http-push'];
    assert.deepEqual([...still, ...counted, ...byWords, ...pushes].sort(), [...GIT_BUILTINS].sort());
    for (const [names, moves] of [[still, false], [counted, true]] as const) {
      for (const name of names) {
        const found = await destinations(`git ${name}; git push origin x`);
        assert.equal(found.at(-1)?.textUnread, moves, name);
      }
    }
  });

  it('counts an action of a git command that may move a ref, not one that shows', async () => {
    const unread = async (words: string): Promise<boolean | undefined> => (await destinations(`git ${words}; git push origin x`)).at(-1)?.textUnread;
    for (const words of [
      ...['submodule foreach "git commit -m x"', 'submodule update --init', 'submodule --quiet add ../lib', 'submodule $X', 'reflog expire --updateref --all', 'reflog delete x@{0}'],
      ...['reflog drop x', 'reflog $X', 'refs migrate --ref-format=reftable', 'refs $X'],
    ]) {
      assert.equal(await unread(words), true, words);
    }
    for (const words of ['submodule', 'submodule --quiet status', 'submodule summary', 'submodule init', 'reflog', 'reflog -n 5', 'reflog show main', 'reflog HEAD', 'reflog exists x', 'refs verify', 'refs list']) {
      assert.equal(await unread(words), false, words);
    }
  });

  describe('an earlier push to a code host moves remote-tracking refs', () => {
    const remotes = { origin: `${REMOTE}\n`, first: `${REMOTE}\n`, second: 'https://github.com/acme/site.git\n' };
    const unread = async (later: string, rules = '', earlier = 'git push first HEAD:x'): Promise<boolean | undefined> => {
      const found = await destinations(`${earlier} && ${later}`, fake(remotes, rules).reads);
      assert.equal(found[0]?.textUnread, false, 'the first push');
      return found.at(-1)?.textUnread;
    };

    it('marks the text of a later push that may send one', async () => {
      for (const refspecs of [
        ...['first/x:refs/heads/x', '+first/x:refs/heads/x', 'refs/remotes/first/x:refs/heads/x', 'remotes/first/x:refs/heads/x', 'first/x~1:refs/heads/x', 'y first/x:refs/heads/x'],
        ...['first:refs/heads/x', 'feat/x', "'refs/remotes/first/*:refs/heads/*'", "'refs/*:refs/*'", "'@{u}:refs/heads/x'", "'main@{push}:refs/heads/x'", '"$B:refs/heads/x"', '--mirror', '--$X x'],
      ]) {
        assert.equal(await unread(`git push second ${refspecs}`), true, refspecs);
      }
      assert.equal(await unread('git send-pack https://github.com/acme/site.git first/x:refs/heads/x'), true);
      assert.equal(await unread('git push second first/x:refs/heads/x', '', 'git push first -d x'), true);
    });

    it('leaves the text of one that sends the commit checked out, an id, a plain branch or tags', async () => {
      for (const refspecs of [
        ...['', 'HEAD', 'HEAD:x', '@:x', 'HEAD~1:refs/heads/x', 'x', 'x:feat/y', 'refs/heads/feat/x', 'heads/feat/x', `${'a'.repeat(40)}:refs/heads/x`, "'x@{1}:refs/heads/x'"],
        ...['tag v/1', '--tags', '--all', ':feat/x', '-d feat/x', ':', "'refs/heads/*:refs/heads/*'", "'refs/tags/*'", "x '^feat/x'", '--dry-run first/x'],
      ]) {
        assert.equal(await unread(`git push second ${refspecs}`), false, refspecs);
      }
      assert.equal(await unread('git push second first/x', '', 'git push --dry-run first HEAD:x'), false);
      assert.equal((await destinations('git push second first/x; git push first x', fake(remotes).reads))[0]?.textUnread, false);
    });

    it('knows the remote of an earlier push that names it by an option, or not at all', async () => {
      assert.equal(await unread('git push second origin:refs/heads/x', '', 'git push'), true);
      assert.equal(await unread('git push second first:refs/heads/x', '', 'git push --repo=first'), true);
      assert.equal(await unread('git push second first:refs/heads/x', '', 'git push'), false);
      assert.equal(await unread('git push second :old', '', 'git push'), false);
    });

    it('marks the text of a later push when the first remote maps the refs it fetches outside refs/remotes', async () => {
      for (const map of ['+refs/heads/*:refs/heads/*', 'refs/heads/*:refs/own/*', '+refs/heads/x:y']) {
        assert.equal(await unread('git push second x', `remote.first.fetch\n${map}\0`), true, map);
        assert.equal(await unread('git push second x', `remote.second.fetch\n${map}\0`), false, map);
      }
      for (const map of ['+refs/heads/*:refs/remotes/first/*', 'refs/heads/x', 'refs/heads/x:', '^refs/heads/x']) {
        assert.equal(await unread('git push second x', `remote.first.fetch\n${map}\0`), false, map);
      }
      const { git } = fake(remotes).reads;
      const broken = { ...fake(remotes).reads, git: (dir: string, args: readonly string[]) => (args.at(-1)?.includes('fetch') === true ? { status: 128, stdout: '' } : git(dir, args)) };
      assert.equal((await destinations('git push first HEAD:x; git push second x', broken)).at(-1)?.textUnread, true);
    });

    it("goes by the remote's own config for a push that names no ref", async () => {
      for (const rules of ['remote.second.push\nrefs/remotes/first/*:refs/heads/*\0', 'remote.second.push\nx\0remote.second.push\nfirst/x:x\0', 'remote.second.mirror\ntrue\0', 'remote.second.mirror\0']) {
        assert.equal(await unread('git push second', rules), true, rules);
        assert.equal(await unread('git push second x', rules), false, rules);
        assert.equal(await unread('git push second --tags', rules), false, rules);
      }
      assert.equal(await unread('git push second --all', 'remote.second.mirror\ntrue\0'), true);
      assert.equal(await unread('git push second --all', 'remote.other.mirror\ntrue\0'), false);
      for (const rules of ['remote.second.push\nrefs/heads/*:refs/heads/*\0', 'remote.other.push\nfirst/x:x\0', 'remote.other.mirror\ntrue\0', 'remote.second.mirror\nfalse\0']) {
        assert.equal(await unread('git push second', rules), false, rules);
      }
    });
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

  it('is not placed in a folder when a program of its own takes the push there', async () => {
    const OWN = '? a program of its own takes the push in that folder';
    repo.git('remote', 'add', 'near', '/srv/git/web.git');
    assert.deepEqual(await placed('git push near', reads, repo.dir), ['local']);
    for (const words of ['push --receive-pack=x near', 'push --exec x near', 'push --rece=x near', 'push --receive-pack=x /srv/git/web.git', 'send-pack --receive-pack=x /srv/git/web.git main', 'send-pack --exec=x /srv/git/web.git main']) {
      assert.deepEqual(await placed(`git ${words}`, reads, repo.dir), [OWN], words);
    }
    for (const words of ['push --receive-pack=x --no-receive-pack near', 'send-pack /srv/git/web.git main']) {
      assert.deepEqual(await placed(`git ${words}`, reads, repo.dir), ['local'], words);
    }
    assert.deepEqual(await placed('git push --receive-pack=x many', reads, repo.dir), ['acme/one', 'acme/two']);
    repo.git('config', 'remote.near.receivepack', SECRET);
    assert.deepEqual(await placed('git push near', reads, repo.dir), [OWN]);
  });

  it('leaves a typed address unplaced when a rule of the config has no value', async () => {
    const broken = repo.write('.git/broken', '[url "https://b.example.com/"]\n\tinsteadOf\n');
    const git: PushReads['git'] = (dir, args) => (args[0] === 'config' ? answer(dir, ['config', '--file', broken, ...args.slice(1)]) : answer(dir, args));
    assert.deepEqual(await placed(`git push ${REMOTE}`, { ...reads, git }, repo.dir), ['? the git config holds an address rule with no value']);
  });
});

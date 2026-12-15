import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXIT } from '../cli/runtime.ts';
import { KIT_CLONES_FOLDER } from '../core/home.ts';
import {
  ASKED_YES,
  askProgram,
  makeFolderAlone,
  namesIn,
  STAGING_PREFIX,
  compareReleases,
  folderStamp,
  installTeamrig,
  kitVersionOf,
  kitHomeOf,
  parseInstallArgs,
  releaseTagOf,
  RELEASE_REPO,
  runInstall,
  runProgram,
  USAGE,
  elsewhereText,
  pinnedVersionOf,
  tagCommitOf,
  textOrNone,
  type InstallEnvironment,
  type InstallInput,
  type InstallRun,
} from './install-teamrig.ts';

interface Call {
  readonly command: string;
  readonly args: readonly string[];
}

type Rule = { readonly when: (call: Call) => boolean; readonly give: InstallRun };

const SHA = 'a'.repeat(40);

/** What a release clone answers: its teamrig's version and its commit. */
const CLONE_RULES: readonly Rule[] = [
  { when: (call) => call.command !== 'git' && call.args.at(-1) === '--version', give: { code: 0, out: 'teamrig 1.2.3' } },
  { when: (call) => call.command === 'git' && call.args.includes('rev-parse'), give: { code: 0, out: SHA } },
];

/**
 * A runner that records each call and answers from the first rule whose test matches, then as a release clone does,
 * else exit 0 with no output.
 */
function fakeRunner(rules: readonly Rule[] = []) {
  const calls: Call[] = [];
  const run = (command: string, args: readonly string[]): InstallRun => {
    const call = { command, args };
    calls.push(call);
    return [...rules, ...CLONE_RULES].find((rule) => rule.when(call))?.give ?? { code: 0, out: '' };
  };
  return { calls, run };
}

const KIT = '/home/user/.teamrig';
// From the constant the install guard keeps, so the script's spelled folder and the guarded one stay one (T5714).
const CLONE = `${KIT}/${KIT_CLONES_FOLDER}/teamrig`;
const CLI = `${CLONE}/plugins/teamrig/dist/cli/main.js`;

const LAUNCHER = `${KIT}/bin/teamrig.mjs`;

const STAMP = '20261125T183005Z';
const FRESH = `${CLONE}.new-${STAMP}`;
const ASIDE = `${CLONE}.old-${STAMP}`;

/** A rename that records each move as `from>to`, and throws for the moves `failing` names. */
function fakeRename(failing: readonly string[] = []) {
  const moves: string[] = [];
  const rename = (from: string, to: string): void => {
    if (failing.includes(`${from}>${to}`)) {
      throw new Error('EPERM');
    }
    moves.push(`${from}>${to}`);
  };
  return { moves, rename };
}

function input(overrides: Partial<InstallInput> = {}, present: readonly string[] = []): InstallInput {
  return {
    kitHome: KIT,
    platform: 'linux',
    nodePath: '/usr/bin/node',
    hosts: [],
    write: false,
    exists: (path) => present.includes(path),
    rename: fakeRename().rename,
    cwd: '/home/user',
    stamp: STAMP,
    pinned: undefined,
    channel: 'stable',
    attestation: true,
    readText: () => undefined,
    interactive: false,
    ask: () => 0,
    random: 'r1',
    makeFolder: () => undefined,
    remove: () => undefined,
    list: () => [],
    ...overrides,
  };
}

const TAG_LISTING: Rule = { when: (call) => call.args[0] === 'ls-remote', give: { code: 0, out: `${SHA}\trefs/tags/v1.2.3` } };

const words = (call: Call): string => [call.command, ...call.args].join(' ');

describe('installTeamrig', () => {
  it('clones the release branch shallowly into the teamrig home and runs the installed teamrig', () => {
    const { calls, run } = fakeRunner([{ when: (call) => call.args.includes('--version') && call.command === '/usr/bin/node', give: { code: 0, out: 'teamrig 1.2.3' } }]);
    const report = installTeamrig(input({ write: true }), run);
    assert.equal(report.ok, true);
    assert.deepEqual(calls.map(words), [
      'git --version',
      `git clone -q --depth 1 --branch release ${RELEASE_REPO} ${FRESH}`,
      `git -C ${FRESH} rev-parse HEAD`,
      `/usr/bin/node ${FRESH}/plugins/teamrig/dist/cli/main.js --version`,
      `/usr/bin/node ${CLI} kit install --tag v1.2.3 --commit ${SHA} --yes`,
      `/usr/bin/node ${LAUNCHER} install --yes`,
    ]);
    assert.ok(report.lines.includes('teamrig 1.2.3'));
    assert.ok(report.lines.includes(`CLONED ${RELEASE_REPO} (release) into ${CLONE}`));
  });

  it("leaves the PATH to kit install, printing its lines and no step for the person to take by hand", () => {
    const added = 'ADD /home/you/.teamrig/bin to the user\'s PATH (/home/you/.profile), so terminals opened from now on run teamrig';
    const { run } = fakeRunner([
      { when: (call) => call.args.includes('--version') && call.command === '/usr/bin/node', give: { code: 0, out: 'teamrig 1.2.3' } },
      { when: (call) => call.args.includes('kit'), give: { code: 0, out: added } },
    ]);
    const report = installTeamrig(input({ write: true }), run);
    assert.equal(report.ok, true);
    assert.ok(report.lines.includes(added));
    assert.ok(!report.lines.some((line) => /on your PATH|export PATH=|Environment Variables/u.test(line)), report.lines.join('\n'));
  });

  it("installs the clone into the kit home, then sets up each named host through the kit launcher's own install", () => {
    const written = fakeRunner([{ when: (call) => call.args[0] === LAUNCHER, give: { code: 0, out: 'WROTE skills' } }]);
    const report = installTeamrig(input({ hosts: ['one', 'two'], write: true }), written.run);
    assert.deepEqual(written.calls.slice(4).map(words), [
      `/usr/bin/node ${CLI} kit install --tag v1.2.3 --commit ${SHA} --yes`,
      `/usr/bin/node ${LAUNCHER} install --host one --yes`,
      `/usr/bin/node ${LAUNCHER} install --host two --yes`,
    ]);
    assert.ok(report.lines.includes('WROTE skills'));
    assert.match(report.lines.at(-1) ?? '', /trust teamrig's hooks/);
    // The auto mode step needs a team, so the install names it as the step after team setup (T6902).
    assert.match(report.lines.at(-1) ?? '', /Once a team is set up, type `teamrig automode install --yes` once on this machine/);
  });

  it('previews with no clone and no write: git, the install folder and the release tag checked, then what --yes would do', () => {
    const fresh = fakeRunner();
    const { moves, rename } = fakeRename();
    const first = installTeamrig(input({ rename }), fresh.run);
    assert.equal(first.ok, true, first.lines.join('\n'));
    assert.deepEqual(fresh.calls.map(words), ['git --version']);
    assert.deepEqual(first.lines, [
      `WOULD clone ${RELEASE_REPO} (release) into ${CLONE}, install it into the kit home ${KIT} and set up every AI CLI found`,
      '',
      'Nothing was written to the kit home or the hosts yet: run it again with --yes to write them.',
    ]);
    const update = fakeRunner([TAG_LISTING]);
    const pinned = installTeamrig(input({ rename, pinned: '1.2.3', channel: 'preview', hosts: ['one', 'two'] }, [CLONE, `${CLONE}/.git`]), update.run);
    assert.deepEqual(update.calls.map(words), ['git --version', `git ls-remote ${RELEASE_REPO} refs/tags/v1.2.3`]);
    assert.equal(
      pinned.lines[0],
      `WOULD update ${RELEASE_REPO} (v1.2.3) into ${CLONE}, install it into the kit home ${KIT}, update the kit to the preview release and set up one, two`,
    );
    assert.deepEqual(moves, []);
  });

  it('stops at the first named host whose install fails, naming it, setting up no host after it', () => {
    const { calls, run } = fakeRunner([{ when: (call) => call.args.includes('one'), give: { code: 2, out: 'REFUSED no hooks file' } }]);
    const report = installTeamrig(input({ hosts: ['one', 'two'], write: true }), run);
    assert.equal(report.ok, false);
    assert.equal(report.lines.at(-1), 'FAILED install --host one (exit 2):\nREFUSED no hooks file');
    assert.equal(calls.some((call) => call.args.includes('two')), false);
  });

  it('connects no host when the kit install fails, as their lines would run a kit home without this teamrig', () => {
    const { calls, run } = fakeRunner([{ when: (call) => call.args.includes('kit'), give: { code: 2, out: 'REFUSED busy' } }]);
    const report = installTeamrig(input({ hosts: ['one'], write: true }), run);
    assert.equal(report.ok, false);
    assert.equal(report.lines.at(-1), 'FAILED kit install (exit 2):\nREFUSED busy');
    assert.equal(calls.some((call) => call.args[0] === LAUNCHER), false);
  });

  it('stops before any move when the new teamrig prints no version, naming the folder it stays in', () => {
    const { run } = fakeRunner([{ when: (call) => call.args.at(-1) === '--version' && call.command === '/usr/bin/node', give: { code: 0, out: 'hello' } }]);
    const { moves, rename } = fakeRename();
    const report = installTeamrig(input({ rename, write: true }, [CLONE, `${CLONE}/.git`]), run);
    assert.equal(report.ok, false);
    assert.deepEqual(moves, []);
    assert.equal(report.lines.at(-1), `FAILED the new teamrig printed no version (hello); it stays in ${FRESH}; the install in use is unchanged`);
  });

  it('updates by a fresh clone beside the old install, moving the old one aside, never running git inside it', () => {
    const { calls, run } = fakeRunner();
    const { moves, rename } = fakeRename();
    const report = installTeamrig(input({ rename, write: true }, [CLONE, `${CLONE}/.git`]), run);
    assert.equal(report.ok, true);
    assert.deepEqual(calls.filter((call) => call.command === 'git' && call.args[0] === '-C').map((call) => call.args[1]), [FRESH]);
    assert.equal(calls[1]?.args.at(-1), FRESH);
    assert.deepEqual(moves, [`${CLONE}>${ASIDE}`, `${FRESH}>${CLONE}`]);
    assert.ok(report.lines.includes(`UPDATED ${RELEASE_REPO} (release) into ${CLONE}`));
    assert.ok(report.lines.includes(`KEPT the old install at ${ASIDE}: delete it once this one works`));
  });

  it('leaves the old install in place when the new clone or its teamrig fails', () => {
    const steps: readonly { readonly failing: string; readonly when: (call: Call) => boolean }[] = [
      { failing: 'clone', when: (call) => call.args[0] === 'clone' },
      { failing: 'new teamrig', when: (call) => call.command === '/usr/bin/node' },
      { failing: 'commit read', when: (call) => call.args.includes('rev-parse') },
    ];
    for (const { failing, when } of steps) {
      const { run } = fakeRunner([{ when, give: { code: 1, out: 'bad' } }]);
      const { moves, rename } = fakeRename();
      const report = installTeamrig(input({ rename, write: true }, [CLONE, `${CLONE}/.git`]), run);
      assert.equal(report.ok, false, failing);
      assert.deepEqual(moves, [], failing);
    }
  });

  it('moves the old install back when the new one cannot take its place', () => {
    const { moves, rename } = fakeRename([`${FRESH}>${CLONE}`]);
    const report = installTeamrig(input({ rename, write: true }, [CLONE, `${CLONE}/.git`]), fakeRunner().run);
    assert.equal(report.ok, false);
    assert.deepEqual(moves, [`${CLONE}>${ASIDE}`, `${ASIDE}>${CLONE}`]);
    assert.equal(report.lines.at(-1), `FAILED move ${FRESH} to ${CLONE}: Error: EPERM; the install in use is unchanged`);
  });

  it('stops naming the move when the old install cannot be moved aside, connecting no host', () => {
    const { calls, run } = fakeRunner();
    const { moves, rename } = fakeRename([`${CLONE}>${ASIDE}`]);
    const report = installTeamrig(input({ rename, hosts: ['one'], write: true }, [CLONE, `${CLONE}/.git`]), run);
    assert.equal(report.ok, false);
    assert.deepEqual(moves, []);
    assert.equal(report.lines.at(-1), `FAILED move ${CLONE} to ${ASIDE}: Error: EPERM`);
    assert.equal(calls.length, 4);
  });

  it('refuses on Windows when a git program sits in the current folder, before running anything', () => {
    const { calls, run } = fakeRunner();
    const planted = 'D:\\people\\you\\Downloads\\git.cmd';
    const report = installTeamrig(input({ platform: 'win32', kitHome: 'D:\\people\\you\\.teamrig', cwd: 'D:\\people\\you\\Downloads' }, [planted]), run);
    assert.equal(report.ok, false);
    assert.deepEqual(calls, []);
    assert.equal(report.lines.at(-1), `REFUSED ${planted} would run as git; run this from your home folder (cd ~) instead`);
  });

  it('refuses a folder at the install path that is no git clone, running nothing past git --version', () => {
    const { calls, run } = fakeRunner();
    const report = installTeamrig(input({}, [CLONE]), run);
    assert.equal(report.ok, false);
    assert.match(report.lines.join('\n'), /REFUSED .* is not a teamrig install; move it away/);
    assert.deepEqual(calls.map(words), ['git --version']);
  });

  it('stops at the first failing step with its exit and output', () => {
    const { calls, run } = fakeRunner([{ when: (call) => call.args.includes('clone'), give: { code: 128, out: 'fatal: unable to access' } }]);
    const report = installTeamrig(input({ hosts: ['one'], write: true }), run);
    assert.equal(report.ok, false);
    assert.equal(report.lines.at(-1), 'FAILED clone the release branch (exit 128):\nfatal: unable to access');
    assert.equal(calls.length, 2);
  });

  it('asks for git when it is missing', () => {
    const { run } = fakeRunner([{ when: (call) => words(call) === 'git --version', give: { code: -1, out: 'Error: spawnSync git ENOENT' } }]);
    assert.match(installTeamrig(input(), run).lines.join('\n'), /FAILED git is needed: install it from https:\/\/git-scm\.com \(exit -1\)/);
  });

  it('builds Windows paths on win32', () => {
    const { calls, run } = fakeRunner();
    const report = installTeamrig(input({ kitHome: 'D:\\people\\you\\.teamrig', platform: 'win32', nodePath: 'node.exe', write: true }), run);
    assert.equal(calls[1]?.args.at(-1), `D:\\people\\you\\.teamrig\\install\\teamrig.new-${STAMP}`);
    assert.ok(report.lines.includes('teamrig is installed at D:\\people\\you\\.teamrig\\install\\teamrig\\plugins\\teamrig.'), report.lines.join('\n'));
  });

  it("sets up every AI CLI found through the kit launcher's one install when no --host is named", () => {
    const hosts = 'INSTALLED one: teamrig plugin\nSKIPPED two: two not found on PATH';
    const written = fakeRunner([{ when: (call) => call.args[0] === LAUNCHER, give: { code: 0, out: hosts } }]);
    const report = installTeamrig(input({ write: true }), written.run);
    assert.deepEqual(written.calls.filter((call) => call.args[0] === LAUNCHER).map(words), [`/usr/bin/node ${LAUNCHER} install --yes`]);
    assert.ok(report.lines.includes(hosts));
  });

  it("clones the release a package was cut from by its tag, never the branch head, checking the clone is the tag's commit", () => {
    const { calls, run } = fakeRunner([TAG_LISTING]);
    const report = installTeamrig(input({ pinned: '1.2.3', write: true }), run);
    assert.equal(report.ok, true, report.lines.join('\n'));
    assert.deepEqual(calls.map(words), [
      'git --version',
      `git ls-remote ${RELEASE_REPO} refs/tags/v1.2.3`,
      `git -c advice.detachedHead=false clone -q --depth 1 --branch v1.2.3 ${RELEASE_REPO} ${FRESH}`,
      `git -C ${FRESH} rev-parse HEAD`,
      `/usr/bin/node ${FRESH}/plugins/teamrig/dist/cli/main.js --version`,
      `/usr/bin/node ${CLI} kit install --tag v1.2.3 --commit ${SHA} --yes`,
      `/usr/bin/node ${LAUNCHER} install --yes`,
    ]);
    assert.ok(report.lines.includes(`CLONED ${RELEASE_REPO} (v1.2.3) into ${CLONE}`));
  });

  it('runs nothing of a clone whose commit is not the tag\'s, its --version included', () => {
    const moved: Rule = { when: (call) => call.args.includes('rev-parse'), give: { code: 0, out: 'b'.repeat(40) } };
    const { calls, run } = fakeRunner([TAG_LISTING, moved]);
    const report = installTeamrig(input({ pinned: '1.2.3', write: true }), run);
    assert.equal(report.ok, false);
    assert.equal(calls.some((call) => call.command === '/usr/bin/node'), false, calls.map(words).join('\n'));
  });

  it('refuses a pinned release the repository has no tag for, cloning nothing', () => {
    const { calls, run } = fakeRunner([{ when: (call) => call.args[0] === 'ls-remote', give: { code: 0, out: '' } }]);
    const report = installTeamrig(input({ pinned: '1.2.3' }), run);
    assert.equal(report.ok, false);
    assert.equal(report.lines.at(-1), `FAILED ${RELEASE_REPO} has no tag v1.2.3, the release this installer was cut from; nothing changed`);
    assert.equal(calls.some((call) => call.args.includes('clone')), false);
  });

  it('refuses a pinned clone whose teamrig or commit is not the release, moving nothing', () => {
    const cases: readonly { readonly name: string; readonly rule: Rule; readonly line: string }[] = [
      {
        name: 'version',
        rule: { when: (call) => call.command === '/usr/bin/node' && call.args.at(-1) === '--version', give: { code: 0, out: 'teamrig 1.2.4' } },
        line: `FAILED the new teamrig printed teamrig 1.2.4, not v1.2.3, the release this installer was cut from; it stays in ${FRESH}; the install in use is unchanged`,
      },
      {
        name: 'commit',
        rule: { when: (call) => call.args.includes('rev-parse'), give: { code: 0, out: 'b'.repeat(40) } },
        line: `FAILED the clone of v1.2.3 is at ${'b'.repeat(40)}, not the tag's commit ${SHA}; it stays in ${FRESH}; the install in use is unchanged`,
      },
    ];
    for (const { name, rule, line } of cases) {
      const { calls, run } = fakeRunner([TAG_LISTING, rule]);
      const { moves, rename } = fakeRename();
      const report = installTeamrig(input({ pinned: '1.2.3', rename, write: true }, [CLONE, `${CLONE}/.git`]), run);
      assert.equal(report.ok, false, name);
      assert.equal(report.lines.at(-1), line, name);
      assert.deepEqual(moves, [], name);
      assert.equal(calls.some((call) => call.args.includes('kit')), false, name);
    }
  });

  it("clones nothing when the kit home runs the package's release already, setting up the hosts through the kit launcher", () => {
    const current = (path: string): string | undefined => (path === `${KIT}/current` ? '1.2.3\n' : undefined);
    const preview = fakeRunner();
    const previewed = installTeamrig(input({ pinned: '1.2.3', readText: current }, [LAUNCHER]), preview.run);
    assert.equal(previewed.ok, true, previewed.lines.join('\n'));
    assert.deepEqual(preview.calls.map(words), [`/usr/bin/node ${LAUNCHER} install`]);
    assert.equal(previewed.lines[0], `UNCHANGED teamrig 1.2.3 is installed in ${KIT} already; nothing cloned`);
    assert.match(previewed.lines.at(-1) ?? '', /run it again with --yes/);
    const written = fakeRunner();
    installTeamrig(input({ pinned: '1.2.3', readText: current, hosts: ['one'], write: true }, [LAUNCHER]), written.run);
    assert.deepEqual(written.calls.map(words), [`/usr/bin/node ${LAUNCHER} install --host one --yes`]);
  });

  it('refuses a kit home running a newer release than the package, running nothing', () => {
    const { calls, run } = fakeRunner();
    const report = installTeamrig(input({ pinned: '1.2.3', readText: () => '1.10.0' }, [LAUNCHER]), run);
    assert.equal(report.ok, false);
    assert.deepEqual(calls, []);
    assert.equal(
      report.lines.at(-1),
      "REFUSED the kit home runs teamrig 1.10.0, newer than this installer's 1.2.3; an install never moves it down (teamrig kit use <version> does); nothing changed",
    );
  });

  it('clones the release when the kit home runs an older one, has no launcher, names no version, or the run pins nothing', () => {
    const cases: readonly { readonly name: string; readonly pinned: string | undefined; readonly current: string; readonly present: readonly string[] }[] = [
      { name: 'older', pinned: '1.2.3', current: '1.2.2', present: [LAUNCHER] },
      { name: 'no launcher', pinned: '1.2.3', current: '1.2.3', present: [] },
      { name: 'no version', pinned: '1.2.3', current: 'garbage', present: [LAUNCHER] },
      { name: 'not pinned', pinned: undefined, current: '1.2.3', present: [LAUNCHER] },
    ];
    for (const { name, pinned, current, present } of cases) {
      const { calls, run } = fakeRunner([TAG_LISTING]);
      const report = installTeamrig(input({ pinned, readText: () => current, write: true }, present), run);
      assert.equal(report.ok, true, name);
      assert.ok(calls.some((call) => call.args.includes('clone')), name);
      assert.equal(report.lines.some((line) => line.startsWith('UNCHANGED')), false, name);
    }
  });

  it("moves a fresh install to the preview channel through the clone's own kit update, before the hosts", () => {
    const preview = fakeRunner();
    installTeamrig(input({ channel: 'preview', write: true }), preview.run);
    assert.deepEqual(preview.calls.slice(4).map(words), [
      `/usr/bin/node ${CLI} kit install --tag v1.2.3 --commit ${SHA} --yes`,
      `/usr/bin/node ${CLI} kit update --channel preview --yes`,
      `/usr/bin/node ${LAUNCHER} install --yes`,
    ]);
    const written = fakeRunner();
    installTeamrig(input({ channel: 'preview', attestation: false, write: true }), written.run);
    assert.equal(words(written.calls[5] ?? { command: '', args: [] }), `/usr/bin/node ${CLI} kit update --channel preview --no-attestation --yes`);
  });

  it('updates a kit home at or past the pinned release to preview through its launcher, cloning nothing', () => {
    for (const current of ['1.2.3', '1.10.0']) {
      const { calls, run } = fakeRunner();
      const report = installTeamrig(input({ pinned: '1.2.3', channel: 'preview', readText: () => current }, [LAUNCHER]), run);
      assert.equal(report.ok, true, current);
      assert.deepEqual(calls.map(words), [`/usr/bin/node ${LAUNCHER} kit update --channel preview`, `/usr/bin/node ${LAUNCHER} install`], current);
    }
  });

  it('sets up no host when the preview update fails', () => {
    const { calls, run } = fakeRunner([{ when: (call) => call.args.includes('update'), give: { code: 1, out: 'REFUSED gh is not on PATH' } }]);
    const report = installTeamrig(input({ channel: 'preview', write: true }), run);
    assert.equal(report.ok, false);
    assert.equal(report.lines.at(-1), 'FAILED kit update --channel preview (exit 1):\nREFUSED gh is not on PATH');
    assert.equal(calls.some((call) => call.args[0] === LAUNCHER), false);
  });

  it("stops naming the kit launcher's install when a CLI it found failed, after the kit install", () => {
    const { run } = fakeRunner([{ when: (call) => call.args[0] === LAUNCHER, give: { code: 1, out: 'FAILED one: plugin install exited 1' } }]);
    const report = installTeamrig(input({ write: true }), run);
    assert.equal(report.ok, false);
    assert.equal(report.lines.at(-1), 'FAILED install (exit 1):\nFAILED one: plugin install exited 1');
  });
});

const STAGING = `${KIT}/install/${STAGING_PREFIX}${STAMP}-r1`;
const STAGED_CLI = `${STAGING}/plugins/teamrig/dist/cli/main.js`;

interface Asked {
  readonly words: string;
  readonly cwd: string;
}

/** An asker that records each run and answers with `code`, as the release's own `install --ask` exits. */
function fakeAsker(code: number) {
  const asked: Asked[] = [];
  const ask = (command: string, args: readonly string[], cwd: string): number => {
    asked.push({ words: [command, ...args].join(' '), cwd });
    return code;
  };
  return { asked, ask };
}

/** Folder calls recorded: the folders made and removed, `failMake` and `failRemove` throwing as the disk would. */
function fakeFolders(options: { readonly failMake?: boolean; readonly failRemove?: boolean; readonly names?: readonly string[] } = {}) {
  const made: string[] = [];
  const removed: string[] = [];
  const listed: string[] = [];
  return {
    made,
    removed,
    listed,
    makeFolder: (path: string): void => {
      if (options.failMake === true) throw new Error('EEXIST');
      made.push(path);
    },
    remove: (path: string): void => {
      if (options.failRemove === true) throw new Error('EBUSY');
      removed.push(path);
    },
    list: (folder: string): readonly string[] => {
      listed.push(folder);
      return options.names ?? [];
    },
  };
}

describe('installTeamrig in a terminal without --yes', () => {
  it('stages the release, lets its own install --ask take the yes, then installs that staged clone with no second clone', () => {
    const { calls, run } = fakeRunner();
    const { asked, ask } = fakeAsker(ASKED_YES);
    const folders = fakeFolders();
    const { moves, rename } = fakeRename();
    const report = installTeamrig(input({ interactive: true, ask, rename, ...folders }), run);
    assert.equal(report.ok, true, report.lines.join('\n'));
    assert.deepEqual(folders.made, [STAGING]);
    assert.deepEqual(calls.map(words), [
      'git --version',
      `git clone -q --depth 1 --branch release ${RELEASE_REPO} ${STAGING}`,
      `git -C ${STAGING} rev-parse HEAD`,
      `/usr/bin/node ${STAGED_CLI} --version`,
      `/usr/bin/node ${CLI} kit install --tag v1.2.3 --commit ${SHA} --yes`,
      `/usr/bin/node ${LAUNCHER} install --yes`,
    ]);
    assert.deepEqual(asked, [{ words: `/usr/bin/node ${STAGED_CLI} install --ask --tag v1.2.3 --commit ${SHA}`, cwd: KIT }]);
    assert.deepEqual(moves, [`${STAGING}>${CLONE}`]);
    assert.deepEqual(folders.removed, []);
    assert.match(report.lines.at(-1) ?? '', /trust teamrig's hooks/);
  });

  it('asks once per named host, and installs only when every one is a yes', () => {
    const { asked, ask } = fakeAsker(ASKED_YES);
    installTeamrig(input({ interactive: true, ask, hosts: ['one', 'two'] }), fakeRunner().run);
    assert.deepEqual(
      asked.map((one) => one.words),
      ['one', 'two'].map((host) => `/usr/bin/node ${STAGED_CLI} install --ask --tag v1.2.3 --commit ${SHA} --host ${host}`),
    );
  });

  it('reads a no, an old release refusing --ask, or a killed run as no: nothing moved or installed, the staging removed', () => {
    for (const code of [0, EXIT.usage, -1]) {
      const { calls, run } = fakeRunner();
      const folders = fakeFolders();
      const { moves, rename } = fakeRename();
      const report = installTeamrig(input({ interactive: true, ask: fakeAsker(code).ask, rename, ...folders }), run);
      assert.equal(report.ok, true, String(code));
      assert.deepEqual(moves, [], String(code));
      assert.deepEqual(folders.removed, [STAGING], String(code));
      assert.equal(calls.some((call) => call.args.includes('kit') || call.args[0] === LAUNCHER), false, String(code));
      assert.equal(report.lines.at(-1), 'Nothing was written to the kit home or the hosts yet: run it again with --yes to write them.', String(code));
    }
  });

  it('previews off a terminal: no staging folder made, no leftover swept, nothing asked', () => {
    const folders = fakeFolders({ names: [`${STAGING_PREFIX}old-x`] });
    const { asked, ask } = fakeAsker(ASKED_YES);
    const report = installTeamrig(input({ ask, ...folders }), fakeRunner().run);
    assert.match(report.lines[0] ?? '', /^WOULD clone /);
    assert.deepEqual([folders.made, folders.removed, folders.listed, asked], [[], [], [], []]);
  });

  it("removes a stopped run's leftover staging folders at the start, keeping every other name", () => {
    const folders = fakeFolders({ names: [`${STAGING_PREFIX}20261124T000000Z-ab`, 'teamrig', `teamrig.old-${STAMP}`, 'stagingx'] });
    installTeamrig(input({ interactive: true, ask: fakeAsker(0).ask, ...folders }), fakeRunner().run);
    assert.deepEqual(folders.listed, [`${KIT}/install`]);
    assert.deepEqual(folders.removed, [`${KIT}/install/${STAGING_PREFIX}20261124T000000Z-ab`, STAGING]);
  });

  it('clones nothing when the staging folder cannot be made, removing no folder it did not make', () => {
    const { calls, run } = fakeRunner();
    const folders = fakeFolders({ failMake: true });
    const report = installTeamrig(input({ interactive: true, ...folders }), run);
    assert.equal(report.ok, false);
    assert.equal(report.lines.at(-1), `FAILED make the staging folder ${STAGING}: Error: EEXIST; nothing changed`);
    assert.equal(calls.some((call) => call.args.includes('clone')), false);
    assert.deepEqual(folders.removed, []);
  });

  it('removes the staging folder when a step after it stops the run, saying so', () => {
    const cloneFails = fakeFolders();
    const failed = installTeamrig(input({ interactive: true, ...cloneFails }), fakeRunner([{ when: (call) => call.args.includes('clone'), give: { code: 128, out: 'fatal' } }]).run);
    assert.equal(failed.ok, false);
    assert.deepEqual(cloneFails.removed, [STAGING]);
    const noVersion = fakeFolders();
    const printed = installTeamrig(
      input({ interactive: true, ...noVersion }),
      fakeRunner([{ when: (call) => call.command === '/usr/bin/node' && call.args.at(-1) === '--version', give: { code: 0, out: 'hello' } }]).run,
    );
    assert.equal(printed.lines.at(-1), `FAILED the new teamrig printed no version (hello); ${STAGING} is removed; nothing changed`);
    assert.deepEqual(noVersion.removed, [STAGING]);
  });

  it('names a staging folder it could not remove, so the person deletes it', () => {
    const report = installTeamrig(input({ interactive: true, ...fakeFolders({ failRemove: true }) }), fakeRunner().run);
    assert.ok(report.lines.includes(`KEPT ${STAGING}: it could not be removed (Error: EBUSY); delete it by hand`), report.lines.join('\n'));
  });

  it('asks through the kit launcher when the kit home runs the release already, setting up the hosts only on a yes', () => {
    const current = (path: string): string | undefined => (path === `${KIT}/current` ? '1.2.3' : undefined);
    const yes = fakeAsker(ASKED_YES);
    const said = fakeRunner();
    const report = installTeamrig(input({ pinned: '1.2.3', readText: current, interactive: true, ask: yes.ask }, [LAUNCHER]), said.run);
    assert.deepEqual(yes.asked, [{ words: `/usr/bin/node ${LAUNCHER} install --ask`, cwd: KIT }]);
    assert.deepEqual(said.calls.map(words), [`/usr/bin/node ${LAUNCHER} install --yes`]);
    assert.match(report.lines.at(-1) ?? '', /trust teamrig's hooks/);
    const no = fakeRunner();
    const refused = installTeamrig(input({ pinned: '1.2.3', readText: current, interactive: true, ask: fakeAsker(0).ask }, [LAUNCHER]), no.run);
    assert.deepEqual(no.calls, []);
    assert.match(refused.lines.at(-1) ?? '', /run it again with --yes/);
  });

  it("takes the yes by the exit code the CLI's install --ask gives it", () => {
    assert.equal(ASKED_YES, EXIT.yes);
  });
});

describe('askProgram', () => {
  const here = dirname(fileURLToPath(import.meta.url));

  it('gives the exit code of a program run in the folder named', () => {
    assert.equal(askProgram(process.execPath, ['-e', 'process.exit(process.cwd() === process.argv[1] ? 3 : 4)', here], here), 3);
  });

  it('gives -1 for a program that cannot start', () => {
    assert.equal(askProgram('teamrig-install-no-such-program', [], here), -1);
  });
});

describe('makeFolderAlone and namesIn', () => {
  it('makes a folder with its parents, refuses one there already, and lists names, none for a missing folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'teamrig-install-'));
    try {
      const folder = join(root, 'install', `${STAGING_PREFIX}x`);
      makeFolderAlone(folder);
      assert.equal(existsSync(folder), true);
      assert.throws(() => makeFolderAlone(folder), /EEXIST/);
      assert.deepEqual(namesIn(join(root, 'install')), [`${STAGING_PREFIX}x`]);
      assert.deepEqual(namesIn(join(root, 'missing')), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('kitVersionOf', () => {
  it("gives the release a kit home's current line names, and none for no file or any other text", () => {
    assert.deepEqual(
      [kitVersionOf('0.535.0\r\n'), kitVersionOf(undefined), kitVersionOf('0.535.0-preview.1'), kitVersionOf('../1.2.3'), kitVersionOf('01.2.3')],
      ['0.535.0', undefined, undefined, undefined, undefined],
    );
  });
});

describe('compareReleases', () => {
  it('orders releases by number, a prerelease before its release, prereleases by their numbered parts', () => {
    assert.deepEqual(
      [
        Math.sign(compareReleases('1.10.0', '1.9.9')),
        compareReleases('1.2.3', '1.2.3'),
        Math.sign(compareReleases('1.2.3-preview.1', '1.2.3')),
        Math.sign(compareReleases('1.2.3', '1.2.3-preview.1')),
        Math.sign(compareReleases('1.2.3-preview.10', '1.2.3-preview.2')),
        Math.sign(compareReleases('0.9.0', '1.0.0')),
      ],
      [1, 0, -1, 1, 1, -1],
    );
  });
});

describe('releaseTagOf', () => {
  it("gives the release tag of a teamrig version line, a prerelease's too", () => {
    assert.deepEqual([releaseTagOf('teamrig 0.510.0\n'), releaseTagOf('teamrig 0.510.0-preview.2')], ['v0.510.0', 'v0.510.0-preview.2']);
  });

  it('gives none for any other output', () => {
    assert.deepEqual([releaseTagOf(''), releaseTagOf('teamrig'), releaseTagOf('teamrig 0.510.0 extra'), releaseTagOf('warning\nteamrig 0.510.0')], [undefined, undefined, undefined, undefined]);
  });
});

describe('folderStamp', () => {
  it('gives a UTC stamp holding no character a folder name refuses', () => {
    assert.equal(folderStamp(new Date('2026-11-25T18:30:05.123Z')), STAMP);
  });
});

describe('parseInstallArgs', () => {
  it('takes repeated --host and --yes', () => {
    assert.deepEqual(parseInstallArgs(['--host', 'one', '--yes', '--host', 'two']), { kind: 'args', hosts: ['one', 'two'], write: true, channel: 'stable', attestation: true });
  });

  it('takes a first word install, as npx teamrig install gives it', () => {
    assert.deepEqual(parseInstallArgs(['install', '--yes']), { kind: 'args', hosts: [], write: true, channel: 'stable', attestation: true });
    assert.deepEqual(parseInstallArgs(['install']), { kind: 'args', hosts: [], write: false, channel: 'stable', attestation: true });
  });

  it('gives any other first word to the installed teamrig, and install past the first word is a usage problem', () => {
    assert.deepEqual(parseInstallArgs(['list', '--session', 'x']), { kind: 'elsewhere', word: 'list' });
    assert.deepEqual(parseInstallArgs(['--yes', 'install']), { kind: 'usage', problem: 'unknown argument install' });
  });

  it('refuses --host with no name and an unknown word', () => {
    assert.deepEqual(parseInstallArgs(['--host']), { kind: 'usage', problem: '--host needs a host name' });
    assert.deepEqual(parseInstallArgs(['--host', '--yes']), { kind: 'usage', problem: '--host needs a host name' });
    assert.deepEqual(parseInstallArgs(['--force']), { kind: 'usage', problem: 'unknown argument --force' });
  });

  it('takes --channel stable or preview, and --no-attestation only with preview', () => {
    assert.deepEqual(parseInstallArgs(['install', '--channel', 'preview', '--no-attestation', '--yes']), { kind: 'args', hosts: [], write: true, channel: 'preview', attestation: false });
    assert.deepEqual(parseInstallArgs(['--channel', 'stable']), { kind: 'args', hosts: [], write: false, channel: 'stable', attestation: true });
    const channelProblem = { kind: 'usage', problem: '--channel takes stable or preview' };
    assert.deepEqual([parseInstallArgs(['--channel']), parseInstallArgs(['--channel', 'nightly'])], [channelProblem, channelProblem]);
    assert.deepEqual(parseInstallArgs(['--no-attestation']), { kind: 'usage', problem: '--no-attestation goes only with --channel preview, whose update checks the attestation' });
  });
});

function environment(run: InstallEnvironment['run']) {
  const out: string[] = [];
  const err: string[] = [];
  const env: InstallEnvironment = {
    teamrigHome: undefined,
    platform: 'linux',
    nodePath: '/usr/bin/node',
    home: '/home/user',
    exists: () => false,
    rename: fakeRename().rename,
    cwd: '/home/user',
    now: new Date('2026-11-25T18:30:05Z'),
    run,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    packageText: undefined,
    readText: () => undefined,
    interactive: false,
    ask: () => 0,
    random: 'r1',
    makeFolder: () => undefined,
    remove: () => undefined,
    list: () => [],
  };
  return { env, out, err };
}

describe('runInstall', () => {
  it('prints a usage problem and gives 2, running nothing', () => {
    const { calls, run } = fakeRunner();
    const { env, out, err } = environment(run);
    assert.equal(runInstall(['--force'], env), 2);
    assert.deepEqual(err, [`unknown argument --force\n${USAGE}`]);
    assert.match(USAGE, /^usage: npx teamrig install \[--host <name>\]\.\.\. \[--yes\] \[--channel stable\|preview \[--no-attestation\]\]/);
    assert.deepEqual([out, calls], [[], []]);
  });

  it('points a teamrig command at the installed teamrig in the kit home, giving 2 and running nothing', () => {
    const { calls, run } = fakeRunner();
    const { env, out, err } = environment(run);
    assert.equal(runInstall(['list'], { ...env, teamrigHome: '/kits/mine' }), 2);
    assert.deepEqual([out, calls], [[], []]);
    assert.equal(err.length, 1);
    assert.match(err[0] ?? '', /^teamrig list: this is teamrig's installer, which runs no teamrig command/);
    assert.match(err[0] ?? '', /The installed teamrig runs list: it is in \/kits\/mine\/bin,/);
    assert.match(err[0] ?? '', /npm uninstall -g teamrig/);
  });

  it('installs under the home folder\'s .teamrig, printing to out and giving 0', () => {
    const { calls, run } = fakeRunner();
    const { env, out, err } = environment(run);
    assert.equal(runInstall(['--host', 'one', '--yes'], env), 0);
    assert.equal(calls[1]?.args.at(-1), FRESH);
    assert.ok(out.some((line) => line.startsWith('CLONED ')));
    assert.deepEqual(err, []);
  });

  it('pins the release the package.json beside it names', () => {
    const { calls, run } = fakeRunner([TAG_LISTING]);
    const { env } = environment(run);
    assert.equal(runInstall(['install'], { ...env, packageText: '{"name":"teamrig","version":"1.2.3"}' }), 0);
    assert.equal(calls[1]?.args.join(' '), `ls-remote ${RELEASE_REPO} refs/tags/v1.2.3`);
  });

  it('passes the channel asked for on to the install', () => {
    const { calls, run } = fakeRunner();
    const { env } = environment(run);
    assert.equal(runInstall(['install', '--channel', 'preview', '--no-attestation', '--yes'], env), 0);
    assert.ok(calls.some((call) => call.args.join(' ').endsWith('kit update --channel preview --no-attestation --yes')));
  });

  it("reads the kit home's current version, cloning nothing when it is the pinned release", () => {
    const { calls, run } = fakeRunner();
    const { env, out } = environment(run);
    const kit = '/home/user/.teamrig';
    const pinned = { packageText: '{"name":"teamrig","version":"1.2.3"}', exists: (path: string) => path === `${kit}/bin/teamrig.mjs` };
    assert.equal(runInstall([], { ...env, ...pinned, readText: (path) => (path === `${kit}/current` ? '1.2.3' : undefined) }), 0);
    assert.deepEqual(calls.map(words), [`/usr/bin/node ${kit}/bin/teamrig.mjs install`]);
    assert.match(out[0] ?? '', /^UNCHANGED teamrig 1\.2\.3/);
  });

  it('prints a failed step to err and gives 1', () => {
    const { run } = fakeRunner([{ when: (call) => call.args.includes('clone'), give: { code: 128, out: 'fatal' } }]);
    const { env, out, err } = environment(run);
    assert.equal(runInstall(['--yes'], { ...env, teamrigHome: '/kits/mine' }), 1);
    assert.deepEqual(out, []);
    assert.equal(err.at(-1), 'FAILED clone the release branch (exit 128):\nfatal');
  });
});

describe('runProgram', () => {
  it('gives the exit code and both streams of a program run to its end', () => {
    const result = runProgram(process.execPath, ['-e', 'process.stdout.write("out ");process.stderr.write("err");process.exit(3)']);
    assert.deepEqual(result, { code: 3, out: 'out err' });
  });

  it('gives -1 and the start error for a program that cannot start', () => {
    const result = runProgram('teamrig-install-no-such-program', []);
    assert.equal(result.code, -1);
    assert.match(result.out, /ENOENT/);
  });
});

describe('tagCommitOf', () => {
  it("takes an annotated tag's peeled commit over the tag object's, in either order", () => {
    const peeled = 'c'.repeat(40);
    assert.equal(tagCommitOf(`${SHA}\trefs/tags/v1.2.3\n${peeled}\trefs/tags/v1.2.3^{}\n`, 'v1.2.3'), peeled);
    assert.equal(tagCommitOf(`${peeled}\trefs/tags/v1.2.3^{}\r\n${SHA}\trefs/tags/v1.2.3`, 'v1.2.3'), peeled);
  });

  it("gives a lightweight tag's own commit, and none for another tag or a malformed line", () => {
    assert.equal(tagCommitOf(`${SHA}\trefs/tags/v1.2.3`, 'v1.2.3'), SHA);
    assert.equal(tagCommitOf(`${SHA}\trefs/tags/v1.2.30`, 'v1.2.3'), undefined);
    assert.equal(tagCommitOf(`abc\trefs/tags/v1.2.3`, 'v1.2.3'), undefined);
  });
});

describe('pinnedVersionOf', () => {
  it("gives the teamrig package's release version", () => {
    assert.equal(pinnedVersionOf('{"name":"teamrig","version":"0.540.0"}'), '0.540.0');
    assert.equal(pinnedVersionOf('{"name":"teamrig","version":"0.540.0-preview.1"}'), '0.540.0-preview.1');
  });

  it('pins nothing for no file, text that does not parse, another package, or no release version', () => {
    const texts = [undefined, '{', '[]', 'null', '{"name":"other","version":"1.0.0"}', '{"name":"teamrig"}', '{"name":"teamrig","version":1}', '{"name":"teamrig","version":"0.0.0 x"}'];
    assert.deepEqual(texts.map(pinnedVersionOf), texts.map(() => undefined));
  });
});

describe('textOrNone', () => {
  it("gives a file's text, and none for a missing file", () => {
    assert.match(textOrNone(fileURLToPath(import.meta.url)) ?? '', /describe\('textOrNone'/);
    assert.equal(textOrNone('teamrig-install-no-such-file.json'), undefined);
  });
});

describe('elsewhereText', () => {
  it("names the kit home's bin folder with the platform's own separators", () => {
    assert.match(elsewhereText('start', 'D:\\people\\you\\.teamrig', 'win32'), /it is in D:\\people\\you\\\.teamrig\\bin,/);
  });
});

describe('kitHomeOf', () => {
  it('takes TEAMRIG_HOME when set, else .teamrig under the home folder', () => {
    assert.equal(kitHomeOf('/kits/mine', 'linux', '/home/user'), '/kits/mine');
    assert.equal(kitHomeOf('  ', 'linux', '/home/user'), '/home/user/.teamrig');
    assert.equal(kitHomeOf(undefined, 'win32', 'D:\\people\\you'), 'D:\\people\\you\\.teamrig');
  });
});

describe('the script file', () => {
  it('starts with a node line, so the npm package\'s bin runs where a shell starts it (Linux and macOS)', () => {
    const source = textOrNone(fileURLToPath(new URL('./install-teamrig.ts', import.meta.url))) ?? '';
    assert.equal(source.split('\n')[0], '#!/usr/bin/env node');
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { REGISTER_COMMANDS, REGISTER_POSTING_FLAGS } from '../automode/lines.ts';
import { ADD_ISSUE_FLAGS } from '../cli/commands/add-issue.ts';
import { COMMAND_TABLE } from '../cli/run.ts';
import { ClientInstalls, type ClientSearch, type HomeClient, type HomeShim, type WordAt } from '../exec/client-launch.ts';
import { KIT_SHAPES, kitCallOf, matchesKit, ownClientOf, type KitContext, type KitShape } from './route-kit.ts';
import { NO_HOME_CLIENT } from '../testing/kit-home.ts';
import { READ_ROUTE_COMMANDS } from './route-read.ts';

const CONTEXT: KitContext = { cli: COMMAND_TABLE, ownClient: async (word) => word === 'teamrig' };

const matches = async (shape: KitShape, line: string): Promise<boolean> => matchesKit(shape, line.split(' '), CONTEXT);

describe('matchesKit', () => {
  it('takes each route as the CLI reads it, with the flags and switches it allows', async () => {
    const routes: ReadonlyArray<readonly [KitShape, string]> = [
      [KIT_SHAPES.merge, 'teamrig merge'],
      [KIT_SHAPES.merge, 'teamrig merge --session tr-x --keep-remote --no-delete-local'],
      [KIT_SHAPES.deploy, 'teamrig deploy --session tr-x --repo web'],
      [KIT_SHAPES.execRequest, 'teamrig exec request --session tr-x --file C:/s/req.json'],
      [KIT_SHAPES.worktreeRemove, 'teamrig worktree remove C:/w/t1-x --session tr-x --delete-branch --dry-run'],
      [KIT_SHAPES.register, 'teamrig set T1 --session tr-x --status done --note x'],
      [KIT_SHAPES.register, 'teamrig inbox add --session tr-x --to teamrig --text x'],
      [KIT_SHAPES.register, 'teamrig inbox read'],
    ];
    for (const [shape, line] of routes) {
      assert.equal(await matches(shape, line), true, line);
    }
  });

  it('takes every register command the CLI has but the reads, which the read route takes, so no line matches both', async () => {
    for (const command of REGISTER_COMMANDS) {
      assert.equal(await matches(KIT_SHAPES.register, `teamrig ${command}`), !READ_ROUTE_COMMANDS.has(command), command);
    }
    assert.equal(await matches(KIT_SHAPES.register, 'teamrig list'), false);
  });

  it('takes no add that posts its GitHub issue, so it asks as every GitHub write does, but takes an add kept local', async () => {
    for (const line of [
      'teamrig add --session tr-x --title x --issue Title --issue-body Body',
      'teamrig add --session tr-x --title x --issue-body Body',
      'teamrig add --session tr-x --title x --issue-repo acme/web',
    ]) {
      assert.equal(await matches(KIT_SHAPES.register, line), false, line);
    }
    assert.equal(await matches(KIT_SHAPES.register, 'teamrig add --session tr-x --title x --local private'), true);
    assert.equal(await matches(KIT_SHAPES.register, 'teamrig add --session tr-x --title x --issue-later soon'), true);
  });

  it('refuses every add flag that posts, which is each one but --local and --issue-later (T5457)', () => {
    assert.deepEqual(
      ADD_ISSUE_FLAGS.filter((flag) => flag !== 'local' && flag !== 'issue-later'),
      [...REGISTER_POSTING_FLAGS],
    );
  });

  it('takes no flag the route leaves out, though the CLI takes it', async () => {
    for (const [shape, line] of [
      [KIT_SHAPES.deploy, 'teamrig deploy --session tr-x --targets web --what x'],
      [KIT_SHAPES.worktreeRemove, 'teamrig worktree remove C:/w/t1-x --base main'],
    ] as const) {
      assert.equal(await matches(shape, line), false, line);
    }
  });

  it('takes no line the CLI refuses: an unknown flag, a renamed command, a value missing, a flag twice', async () => {
    for (const [shape, line] of [
      [KIT_SHAPES.merge, 'teamrig merge --force'],
      [KIT_SHAPES.merge, 'teamrig integrate --session tr-x'],
      [KIT_SHAPES.merge, 'teamrig merge --session'],
      [KIT_SHAPES.merge, 'teamrig merge --session a --session b'],
      [KIT_SHAPES.register, 'teamrig set T1 --tier p1'],
      [KIT_SHAPES.register, 'teamrig'],
    ] as const) {
      assert.equal(await matches(shape, line), false, line);
    }
  });

  it('takes no other command, a help request, a -- or the wrong positionals', async () => {
    for (const [shape, line] of [
      [KIT_SHAPES.execRequest, 'teamrig exec approve --session tr-x'],
      [KIT_SHAPES.execRequest, 'teamrig exec run --session tr-x'],
      [KIT_SHAPES.execRequest, 'teamrig exec dry-run --session tr-x'],
      [KIT_SHAPES.register, 'teamrig rules forget'],
      [KIT_SHAPES.register, 'teamrig heavy --session tr-x --what x -- git push'],
      [KIT_SHAPES.merge, 'teamrig merge --help'],
      [KIT_SHAPES.merge, 'teamrig merge -h'],
      [KIT_SHAPES.deploy, 'teamrig deploy --session tr-x --'],
      [KIT_SHAPES.deploy, 'teamrig deploy --session tr-x -- npm ci'],
      [KIT_SHAPES.merge, 'teamrig merge web'],
      [KIT_SHAPES.worktreeRemove, 'teamrig worktree remove'],
      [KIT_SHAPES.worktreeRemove, 'teamrig worktree remove a b'],
      [KIT_SHAPES.worktreeRemove, 'teamrig worktree remove -f'],
    ] as const) {
      assert.equal(await matches(shape, line), false, line);
    }
  });

  it('takes no program word but its own client, and asks only once the line is a route', async () => {
    const asked: string[] = [];
    const context: KitContext = { cli: COMMAND_TABLE, ownClient: async (word) => (asked.push(word), false) };
    assert.equal(await matchesKit(KIT_SHAPES.merge, ['./teamrig', 'merge'], context), false);
    assert.equal(await matchesKit(KIT_SHAPES.merge, ['teamrig', 'merge', '--force'], context), false);
    assert.equal(await matchesKit(KIT_SHAPES.merge, [], context), false);
    assert.deepEqual(asked, ['./teamrig']);
  });
});

describe('kitCallOf', () => {
  it('gives the program word and the CLI reading of a line it reads', () => {
    const call = kitCallOf(['teamrig', 'show', 'T1', '--session', 'tr-x'], COMMAND_TABLE);
    assert.equal(call?.program, 'teamrig');
    assert.equal(call?.parsed.command, 'show');
    assert.deepEqual(call?.parsed.positionals, ['T1']);
    assert.equal(call?.parsed.flags.get('session'), 'tr-x');
  });

  it('gives none for no words, a line the CLI refuses, a help request or a --', () => {
    for (const words of [[], ['teamrig', 'list', '--no-such-flag'], ['teamrig', 'list', '--help'], ['teamrig', 'test', '--', 'x']]) {
      assert.equal(kitCallOf(words, COMMAND_TABLE), undefined, words.join(' '));
    }
  });
});

describe('ownClientOf', () => {
  const INSTALL = 'C:/u/.claude/plugins/cache/teamrig/teamrig/0.215.0';
  const AT: WordAt = { dialect: 'bash', dir: 'C:/w', home: 'C:/u' };
  const installs = new ClientInstalls(INSTALL, 'win32');
  const searchOf = (found: Readonly<Record<string, string>>): ClientSearch => ({ find: async (name) => found[name] });

  it('takes a bare teamrig the hook finds nowhere, which runs the plugin bin Claude Code appends', async () => {
    assert.equal(await ownClientOf(searchOf({}), installs, NO_HOME_CLIENT, AT)('teamrig'), true);
  });

  it('takes a bare teamrig or an absolute path that reaches its own launcher', async () => {
    const own = ownClientOf(searchOf({ teamrig: `${INSTALL}/bin/teamrig` }), installs, NO_HOME_CLIENT, AT);
    assert.equal(await own('teamrig'), true);
    assert.equal(await own(`${INSTALL}/bin/teamrig`), true);
    assert.equal(await own('/c/u/.claude/plugins/cache/teamrig/teamrig/0.215.0/bin/teamrig'), true);
  });

  it('takes the sh shim of the kit home while it runs what this install ships, never the cmd one or a changed one (T8143)', async () => {
    const shims: Readonly<Record<string, HomeShim>> = { 'C:/u/.teamrig/bin/teamrig': 'sh', 'C:/u/.teamrig/bin/teamrig.cmd': 'cmd' };
    const homeOf = (root: string | undefined): HomeClient => ({ shimOf: (file) => shims[file.replaceAll('\\', '/')], rootOf: async () => root });
    const placed = searchOf({ teamrig: 'C:/u/.teamrig/bin/teamrig' });
    const own = ownClientOf(placed, installs, homeOf('C:/u/.teamrig/versions/0.215.0'), AT);
    assert.equal(await own('teamrig'), true);
    assert.equal(await own('/c/u/.teamrig/bin/teamrig'), true);
    assert.equal(await own('C:/u/.teamrig/bin/teamrig.cmd'), false, 'bash runs the sh shim');
    assert.equal(await own('C:/u/bin/teamrig'), false, 'no shim of the kit home');
    assert.equal(await ownClientOf(placed, installs, homeOf(undefined), AT)('teamrig'), false, 'a shim that runs something else');
  });

  it('takes no other client: a shadow on PATH, another version or entry, a relative path, another name', async () => {
    const shadowed = ownClientOf(searchOf({ teamrig: 'C:/u/bin/teamrig' }), installs, NO_HOME_CLIENT, AT);
    assert.equal(await shadowed('teamrig'), false);
    const own = ownClientOf(searchOf({}), installs, NO_HOME_CLIENT, AT);
    for (const word of [
      'C:/u/.claude/plugins/cache/teamrig/teamrig/0.214.0/bin/teamrig',
      `${INSTALL}/bin/teamrig.cmd`,
      `${INSTALL}/dist/cli/main.js`,
      './teamrig',
      'bin/teamrig',
      'Teamrig',
      'git',
    ]) {
      assert.equal(await own(word), false, word);
    }
    const inPlugin = ownClientOf(searchOf({}), installs, NO_HOME_CLIENT, { ...AT, dir: INSTALL });
    assert.equal(await inPlugin('bin/teamrig'), false, 'a relative path, though it reaches the launcher');
  });
});

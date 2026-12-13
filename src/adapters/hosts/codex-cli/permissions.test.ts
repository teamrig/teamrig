import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord, PermissionsAnswer } from '../../../plugin-api/index.ts';
import { codexPermissions } from './permissions.ts';

const permissions = codexPermissions({}, 'linux');
const { document } = permissions;

function valueOf<T>(answer: PermissionsAnswer<T>): T {
  assert.ok(answer.ok, answer.ok ? '' : answer.problem);
  return answer.value;
}

describe('codexPermissions document', () => {
  it('keeps teamrig.rules in the rules folder of Codex home, CODEX_HOME first, on each platform', () => {
    assert.equal(document.path('/people/one'), '/people/one/.codex/rules/teamrig.rules');
    assert.equal(codexPermissions({ CODEX_HOME: '/opt/codex' }, 'linux').document.path('/people/one'), '/opt/codex/rules/teamrig.rules');
    assert.equal(codexPermissions({ CODEX_HOME: '  ' }, 'linux').document.path('/people/one'), '/people/one/.codex/rules/teamrig.rules');
    assert.equal(codexPermissions({}, 'win32').document.path('C:\\people\\one'), 'C:\\people\\one\\.codex\\rules\\teamrig.rules');
    assert.equal(document.backupName, 'codex-rules');
    assert.equal(document.backupExtension, '.rules');
  });

  it('prints one prefix_rule line per rule, allow before forbidden, after a comment header', () => {
    const text = document.format({ allow: ['teamrig list', 'teamrig show'], deny: ['printenv'] });
    assert.deepEqual(text.split('\n').slice(1), [
      'prefix_rule(pattern = ["teamrig", "list"], decision = "allow")',
      'prefix_rule(pattern = ["teamrig", "show"], decision = "allow")',
      'prefix_rule(pattern = ["printenv"], decision = "forbidden")',
      '',
    ]);
    assert.ok(text.startsWith('# '));
  });

  it('reads back every record it writes, words with quotes, backslashes and spaces too', () => {
    const records: readonly JsonRecord[] = [
      { allow: [], deny: [] },
      { allow: ['teamrig list'], deny: [] },
      { allow: ['Bash(git status)', 'say "hi"', 'C:\\tools\\kit run', 'two  spaces'], deny: ['kubectl get secret', 'Get-ChildItem env:'] },
    ];
    for (const record of records) {
      assert.deepEqual(valueOf(document.parse(document.format(record))), record);
    }
  });

  it('reads blank and comment lines as nothing, and CRLF line ends as LF', () => {
    const text = '# a note\r\n\r\nprefix_rule(pattern = ["teamrig", "list"], decision = "allow")\r\n   \r\n';
    assert.deepEqual(valueOf(document.parse(text)), { allow: ['teamrig list'], deny: [] });
    assert.deepEqual(valueOf(document.parse('')), { allow: [], deny: [] });
  });

  it('refuses any line format would not print, naming its line number and never quoting it', () => {
    const foreign = [
      'prefix_rule(pattern = ["git"], decision = "prompt")',
      "prefix_rule(pattern = ['git'], decision = \"allow\")",
      'prefix_rule(pattern = ["git"],decision = "allow")',
      'prefix_rule(pattern = [], decision = "allow")',
      'prefix_rule(pattern = ["git", 1], decision = "allow")',
      'prefix_rule(pattern = ["git"], decision = "allow", justification = "token-abc")',
      'host_executable(name = "git", paths = ["/usr/bin/git",])',
      "host_executable(name = 'git', paths = [\"/usr/bin/git\"])",
      'host_executable(name = "git", paths = ["usr/bin/git"])',
      'host_executable(name = "git", paths = ["/usr/bin/hg"])',
      'host_executable(name = "a/b", paths = ["/usr/bin/b"])',
      'host_executable(name = "git", paths = [])',
      'host_executable(name="git", paths = ["/usr/bin/git"])',
    ];
    for (const line of foreign) {
      const answer = document.parse(`# header\n${line}\n`);
      assert.deepEqual(answer, { ok: false, problem: 'line 2 is not a prefix_rule or host_executable line teamrig writes' }, line);
    }
  });
});

describe('codexPermissions program pins', () => {
  const pins = permissions.programPins;
  const windows = codexPermissions({}, 'win32');

  it('prints a host_executable line per pinned program, after the header and before the rules', () => {
    const text = document.format({ programs: { teamrig: ['/kit/bin/teamrig'] }, allow: ['teamrig list'], deny: [] });
    assert.deepEqual(text.split('\n').slice(1), ['host_executable(name = "teamrig", paths = ["/kit/bin/teamrig"])', 'prefix_rule(pattern = ["teamrig", "list"], decision = "allow")', '']);
  });

  it('reads back every pinned record it writes, on linux and on Windows', () => {
    const linux: JsonRecord = { programs: { teamrig: ['/kit/bin/teamrig', '/opt/kit/teamrig'] }, allow: ['teamrig list'], deny: ['printenv'] };
    assert.deepEqual(valueOf(document.parse(document.format(linux))), linux);
    const win: JsonRecord = { programs: { teamrig: ['C:\\k\\bin\\teamrig.cmd', 'C:\\k\\bin\\teamrig', '\\\\share\\k\\TEAMRIG.EXE'] }, allow: ['teamrig list'], deny: [] };
    assert.deepEqual(valueOf(windows.document.parse(windows.document.format(win))), win);
  });

  it('refuses a second pin of one program, since Codex keeps only the last', () => {
    const line = 'host_executable(name = "teamrig", paths = ["/kit/bin/teamrig"])';
    assert.deepEqual(document.parse(`${line}\n${line}\n`), { ok: false, problem: 'line 2 pins a program an earlier line pins' });
  });

  it('refuses on linux a Windows path, and on Windows a relative one', () => {
    const winLine = 'host_executable(name = "teamrig", paths = ["C:\\\\k\\\\bin\\\\teamrig.cmd"])';
    assert.equal(windows.document.parse(winLine).ok, true);
    assert.equal(document.parse(winLine).ok, false);
    assert.equal(windows.document.parse('host_executable(name = "teamrig", paths = ["bin\\\\teamrig.cmd"])').ok, false);
  });

  it('reads the pinned files of a program, none when it has no pin', () => {
    assert.ok(pins !== undefined);
    assert.deepEqual(pins.read({ programs: { teamrig: ['/kit/bin/teamrig'] } }, 'teamrig'), ['/kit/bin/teamrig']);
    assert.deepEqual(pins.read({ programs: { teamrig: ['/kit/bin/teamrig'] } }, 'git'), []);
    assert.deepEqual(pins.read({ allow: [] }, 'teamrig'), []);
  });

  it('writes a pin in place of the old one, every other setting and pin as it was', () => {
    assert.ok(pins !== undefined);
    const settings: JsonRecord = { programs: { teamrig: ['/old/teamrig'], git: ['/usr/bin/git'] }, allow: ['teamrig list'], deny: ['printenv'] };
    assert.deepEqual(valueOf(pins.write(settings, 'teamrig', ['/new/teamrig'])), { programs: { teamrig: ['/new/teamrig'], git: ['/usr/bin/git'] }, allow: ['teamrig list'], deny: ['printenv'] });
  });

  it('refuses to write a pin Codex would not load: relative, misnamed, empty, or a name with a separator', () => {
    assert.ok(pins !== undefined);
    for (const [program, files] of [
      ['teamrig', ['bin/teamrig']],
      ['teamrig', ['/kit/bin/other']],
      ['teamrig', []],
      ['a/teamrig', ['/kit/a/teamrig']],
    ] as const) {
      assert.equal(pins.write({}, program, files).ok, false, `${program} ${files.join(',')}`);
    }
  });

  it('keeps the pins when the allow list changes', () => {
    const settings: JsonRecord = { programs: { teamrig: ['/kit/bin/teamrig'] }, allow: [], deny: [] };
    assert.deepEqual(valueOf(permissions.writeAllow(settings, ['teamrig list'])), { programs: { teamrig: ['/kit/bin/teamrig'] }, allow: ['teamrig list'], deny: [] });
  });
});

describe('codexPermissions rules', () => {
  it('reads the allow and forbidden rules, a malformed allow list as a problem, and no bypass', () => {
    assert.deepEqual(permissions.read({}), { allow: { ok: true, value: [] }, deny: [], bypass: undefined });
    assert.deepEqual(permissions.read({ allow: ['teamrig list'], deny: ['printenv', 3] }), { allow: { ok: true, value: ['teamrig list'] }, deny: ['printenv'], bypass: undefined });
    assert.deepEqual(permissions.read({ allow: [1] }).allow, { ok: false, problem: 'allow is not a list of texts' });
  });

  it('puts a new allow list in place and keeps the forbidden rules', () => {
    assert.deepEqual(valueOf(permissions.writeAllow({ allow: ['old'], deny: ['printenv'] }, ['teamrig list'])), { allow: ['teamrig list'], deny: ['printenv'] });
  });

  it('words one prefix rule per command prefix, and no trusted routes', () => {
    assert.deepEqual(permissions.prefixAllowRules('teamrig list'), ['teamrig list']);
    assert.equal(permissions.routes, undefined);
    assert.notEqual(permissions.allowSetting, permissions.denySetting);
  });

  it('gives command deny lines only, no bare env, and the PowerShell ones on Windows alone', () => {
    const linux = permissions.denyLines('linux', '/people/sam');
    const windows = permissions.denyLines('win32', '/people/sam');
    assert.ok(linux.includes('printenv'));
    assert.ok(!linux.includes('env') && !windows.includes('env'), 'a bare env prefix would refuse env NAME=value command');
    assert.ok(windows.includes('Get-ChildItem env:'));
    assert.ok(!linux.includes('Get-ChildItem env:'));
    assert.deepEqual(permissions.denyLines('darwin', '/people/sam'), linux);
    for (const line of windows) {
      assert.ok(!/[()*~]/.test(line), `${line} is not a command prefix`);
    }
  });
});

describe('codexPermissions deny rules (T6173)', () => {
  const { denyRules } = permissions;

  /** Each place as `<loads> <folder>`, failing on a single file, which Codex never reads rules from. */
  const foldersOf = (places: ReturnType<typeof denyRules.places>): readonly string[] =>
    places.map((place) => {
      assert.ok(place.kind === 'folder', 'Codex reads every .rules file of a folder');
      return `${place.loads} ${place.folder}`;
    });

  it("reads the system layer's and Codex home's rules folders always, then each .codex/rules from the root down to the project, as trusted only", () => {
    assert.deepEqual(foldersOf(denyRules.places('/people/one', '/work/app')), [
      'always /etc/codex/rules',
      'always /people/one/.codex/rules',
      'trusted-project /.codex/rules',
      'trusted-project /work/.codex/rules',
      'trusted-project /work/app/.codex/rules',
    ]);
    const [, home] = denyRules.places('/people/one', '/work/app');
    assert.ok(home?.kind === 'folder');
    assert.equal(home.pathOf('default.rules'), '/people/one/.codex/rules/default.rules');
    assert.equal(home.pathOf('notes.txt'), undefined);
  });

  it("skips a project's .codex folder that is Codex home, as Codex reads it as the home layer", () => {
    assert.deepEqual(foldersOf(denyRules.places('/people/one', '/people/one/app')), [
      'always /etc/codex/rules',
      'always /people/one/.codex/rules',
      'trusted-project /.codex/rules',
      'trusted-project /people/.codex/rules',
      'trusted-project /people/one/app/.codex/rules',
    ]);
  });

  it('on Windows reads the system layer under ProgramData, C:\\ProgramData when unset, and CODEX_HOME in any case', () => {
    const places = (env: Record<string, string>) => foldersOf(codexPermissions(env, 'win32').denyRules.places('E:\\people\\ada', 'E:\\work\\app'));
    assert.deepEqual(places({ CODEX_HOME: 'E:\\Work\\.CODEX', ProgramData: 'D:\\Data' }), [
      'always D:\\Data\\OpenAI\\Codex\\rules',
      'always E:\\Work\\.CODEX\\rules',
      'trusted-project E:\\.codex\\rules',
      'trusted-project E:\\work\\app\\.codex\\rules',
    ]);
    assert.equal(places({})[0], 'always C:\\ProgramData\\OpenAI\\Codex\\rules');
  });

  it('says one rules file Codex cannot read drops every rule, as its parse error leaves an empty policy', () => {
    assert.equal(denyRules.unreadableDropsAll, true);
  });

  it("adds a missing line to the person's own deny.rules, never teamrig's file, as forbidden rules joined into one line", () => {
    const file = denyRules.addTo('/people/one');
    assert.equal(file, '/people/one/.codex/rules/deny.rules');
    assert.notEqual(file, document.path('/people/one'));
    const how = denyRules.howToAdd(file, ['printenv', 'Get-ChildItem env:']);
    assert.ok(
      how.endsWith('prefix_rule(pattern = ["printenv"], decision = "forbidden"); prefix_rule(pattern = ["Get-ChildItem", "env:"], decision = "forbidden")'),
      how,
    );
    assert.ok(how.startsWith(`add this line to ${file} yourself`), how);
  });

  describe('edit of deny.rules (T7021)', () => {
    const edit = denyRules.edit;
    if (edit === undefined) throw new Error('Codex CLI has no deny edit');
    const own = "# mine\r\nprefix_rule(pattern = ['printenv'], decision = 'forbidden')\r\nprefix_rule(pattern = [\"git\", \"push\"], decision = \"prompt\")";

    it('creates the file with its header and one rule a line, which reads back as the lines', () => {
      const created = valueOf(edit.add(undefined, ['printenv', 'Get-ChildItem env:']));
      assert.match(created, /^# Secret deny lines added by teamrig install;.*\n/);
      assert.ok(created.endsWith('prefix_rule(pattern = ["printenv"], decision = "forbidden")\nprefix_rule(pattern = ["Get-ChildItem", "env:"], decision = "forbidden")\n'), created);
      assert.deepEqual(valueOf(denyRules.read(created)), ['printenv', 'Get-ChildItem env:']);
    });

    it("adds only the lines the person's file lacks in any spelling, after the person's text, which stays as written", () => {
      const added = valueOf(edit.add(own, ['printenv', 'env', 'env']));
      assert.equal(added, `${own}\nprefix_rule(pattern = ["env"], decision = "forbidden")\n`);
      assert.deepEqual(edit.add(added, ['printenv', 'env']), { ok: true, value: added });
    });

    it("takes out only the lines in teamrig's form, leaving the person's own spelling and line breaks", () => {
      const added = valueOf(edit.add(own, ['printenv', 'env']));
      assert.equal(valueOf(edit.remove(added, ['printenv', 'env'])), `${own}\n`);
      assert.deepEqual(edit.remove(own, ['env']), { ok: true, value: own });
    });

    it('never rewrites a file Codex could not read, nor adds a line it would not read back', () => {
      assert.equal(edit.add('prefix_rule(pattern = ["a"', ['env']).ok, false);
      assert.equal(edit.remove('prefix_rule(pattern = ["a"', ['env']).ok, false);
      // JSON escapes a NUL word as \u0000, which Codex's string reader does not take.
      assert.deepEqual(edit.add(undefined, ['\u0000']), { ok: false, problem: 'a deny line Codex CLI would not read back' });
    });
  });

  it("reads the forbidden rules of teamrig's own file back", () => {
    const lines = permissions.denyLines('win32', 'C:\\people\\sam');
    assert.deepEqual(valueOf(denyRules.read(document.format({ allow: ['teamrig list'], deny: [...lines] }))), lines);
  });
});

describe('codexPermissions block rules (T6903)', () => {
  const perFile = permissions.denyRules.blockRules;
  if (perFile === undefined) throw new Error('Codex CLI reads no block rules from its rules files');
  const shown = (text: string, program = 'teamrig', on = perFile): string[] => valueOf(on(text, program)).map((rule) => `${rule.effect} ${rule.setting}: ${rule.rule}`);

  it('lists the forbidden and prompt rules on the program in any file, in any spelling, and none that allow or name another', () => {
    const text = [
      "prefix_rule(pattern = ['teamrig', 'merge'], decision = 'forbidden')",
      'prefix_rule(pattern=[["teamrig", "npx"], "queue"], decision="prompt")',
      'prefix_rule(pattern = ["teamrig", "list"])',
      'prefix_rule(pattern = ["git", "push"], decision = "forbidden")',
    ].join('\n');
    assert.deepEqual(shown(text), [
      'deny prefix_rule decision "forbidden": prefix_rule(pattern = ["teamrig", "merge"], decision = "forbidden")',
      'ask prefix_rule decision "prompt": prefix_rule(pattern = [["teamrig","npx"], "queue"], decision = "prompt")',
    ]);
  });

  it('matches the program as Codex does on Windows: case and a program suffix aside', () => {
    const windows = codexPermissions({}, 'win32').denyRules.blockRules;
    assert.ok(windows !== undefined);
    assert.equal(shown('prefix_rule(pattern = ["TeamRig.cmd", "merge"], decision = "forbidden")', 'teamrig', windows).length, 1);
    assert.deepEqual(shown('prefix_rule(pattern = ["TeamRig.cmd", "merge"], decision = "forbidden")'), []);
  });

  it('answers a problem for a file Codex could not read, never its text', () => {
    const answer = perFile('prefix_rule(pattern = ["teamrig"', 'teamrig');
    assert.equal(answer.ok, false);
  });

  it("lists the forbidden rules of teamrig's own file on the program", () => {
    const { blockRules } = permissions;
    assert.ok(blockRules !== undefined);
    assert.deepEqual(blockRules({ allow: ['teamrig list'], deny: ['teamrig merge', 'printenv'] }, 'teamrig'), [
      { setting: 'prefix_rule decision "forbidden"', rule: 'prefix_rule(pattern = ["teamrig", "merge"], decision = "forbidden")', effect: 'deny' },
    ]);
  });
});

describe('codexPermissions bypass files (T6163)', () => {
  function bypassFilesOf(env: Record<string, string>, platform: NodeJS.Platform) {
    const files = codexPermissions(env, platform).bypassFiles;
    assert.ok(files !== undefined, 'Codex CLI keeps its prompts setting in config.toml, apart from its rules file');
    return files;
  }
  const files = bypassFilesOf({}, 'linux');

  it("words approval_policy never as prompts off, with sandbox_mode danger-full-access beside it, in either quote and with a comment", () => {
    assert.equal(files.read('approval_policy = "never"\n'), 'approval_policy is never');
    assert.equal(files.read("approval_policy = 'never' # trusted box\r\nmodel = \"o3\"\r\n"), 'approval_policy is never');
    assert.equal(files.read('sandbox_mode = "danger-full-access"\napproval_policy = "never"\n'), 'approval_policy is never and sandbox_mode is danger-full-access');
  });

  it('reads no bypass where Codex still asks, or where the key is not a root key Codex reads', () => {
    for (const text of [
      '',
      'approval_policy = "on-request"\n',
      'sandbox_mode = "danger-full-access"\n',
      '# approval_policy = "never"\n',
      '[profiles.yolo]\napproval_policy = "never"\n',
      'profiles.yolo.approval_policy = "never"\n',
      'notes = """\napproval_policy = "never"\n"""\n',
      'approval_policy = "never-ish"\n',
      'approval_policy = never\n',
    ]) {
      assert.equal(files.read(text), undefined, text);
    }
  });

  it("looks in Codex's own folder for config.toml and each named profile, and in the project's .codex for config.toml", () => {
    const [own, project] = files.places;
    assert.ok(own !== undefined && project !== undefined && files.places.length === 2);
    assert.equal(own.folder('/srv/people/ada', '/work/app'), '/srv/people/ada/.codex');
    assert.equal(bypassFilesOf({ CODEX_HOME: '/opt/codex' }, 'linux').places[0]?.folder('/srv/people/ada', '/work/app'), '/opt/codex');
    assert.equal(bypassFilesOf({}, 'win32').places[1]?.folder('E:\\people\\ada', 'E:\\work\\app'), 'E:\\work\\app\\.codex');
    assert.deepEqual(['config.toml', 'yolo.config.toml', '.config.toml', 'hooks.json', 'config.toml.bak'].map((name) => own.holds(name)), [true, true, false, false, false]);
    assert.equal(project.folder('/srv/people/ada', '/work/app'), '/work/app/.codex');
    assert.deepEqual(['config.toml', 'yolo.config.toml'].map((name) => project.holds(name)), [true, false]);
  });
});

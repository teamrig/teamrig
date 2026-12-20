import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { jsonSettingsDenyRules, type HostDenyRules } from '../ports/host/index.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { shippedPermissions } from '../testing/shipped-permissions.ts';
import { missingDenyLines, readDenyRules, readEffectiveDenyLines } from './deny-lines.ts';

const HOME = '/u';
const PROJECT = '/w/app';
/** The tests' paths are POSIX spellings, so the files are told apart by POSIX rules. */
const PLATFORM = 'linux';
const USER = join(HOME, '.claude', 'settings.json');
const SHARED = join(PROJECT, '.claude', 'settings.json');
const LOCAL = join(PROJECT, '.claude', 'settings.local.json');
const PERMISSIONS = shippedPermissions();
const LINES = PERMISSIONS.denyLines('linux', '/people/sam');
const JSON_RULES = jsonSettingsDenyRules(
  {
    userSettings: (home) => join(home, '.claude', 'settings.json'),
    folderSettings: (folder) => [
      { path: join(folder, '.claude', 'settings.json'), kind: 'shared' },
      { path: join(folder, '.claude', 'settings.local.json'), kind: 'local' },
    ],
  },
  (settings) => PERMISSIONS.read(settings).deny,
  'permissions.deny',
);

/** A host whose deny rules are one `deny <rule>` per line in every `.deny` file of a folder; `!` anywhere is unreadable. */
const RULES_FOLDER = join(HOME, 'rules');
const FOLDER_RULES: HostDenyRules = {
  places: (_home, project) => [
    { kind: 'folder', loads: 'always', folder: RULES_FOLDER, pathOf: (name) => (name.endsWith('.deny') ? join(RULES_FOLDER, name) : undefined) },
    { kind: 'file', loads: 'trusted-project', path: join(project, 'project.deny') },
  ],
  unreadableDropsAll: true,
  read: (text) =>
    text.includes('!')
      ? { ok: false, problem: 'a rule never ends' }
      : { ok: true, value: text.split('\n').flatMap((line) => (line.startsWith('deny ') ? [line.slice('deny '.length)] : [])) },
  addTo: () => join(RULES_FOLDER, 'own.deny'),
  howToAdd: (file, lines) => `add ${lines.join(', ')} to ${file}`,
};

describe('readDenyRules', () => {
  it('reads the deny strings of each file that exists, in order, leaving out a missing one and anything not a string', async () => {
    const files = new MemoryFiles({
      [USER]: JSON.stringify({ permissions: { allow: ['Bash(git log)'], deny: ['Bash(env)', 7, 'Read(~/.npmrc)'] } }),
      [LOCAL]: JSON.stringify({ permissions: { deny: ['Read(//**/.env)'] } }),
    });
    assert.deepEqual(await readDenyRules(JSON_RULES, files, HOME, PROJECT, PLATFORM), [
      { kind: 'deny', path: USER, loads: 'always', deny: ['Bash(env)', 'Read(~/.npmrc)'] },
      { kind: 'deny', path: LOCAL, loads: 'always', deny: ['Read(//**/.env)'] },
    ]);
  });

  it('reads no lines from a file without permissions, or whose deny is no list', async () => {
    const files = new MemoryFiles({
      [USER]: JSON.stringify({ model: 'opus' }),
      [SHARED]: JSON.stringify({ permissions: { deny: 'Bash(env)' } }),
    });
    assert.deepEqual(await readDenyRules(JSON_RULES, files, HOME, PROJECT, PLATFORM), [
      { kind: 'deny', path: USER, loads: 'always', deny: [] },
      { kind: 'deny', path: SHARED, loads: 'always', deny: [] },
    ]);
  });

  it("marks a file the host cannot read unreadable with the host's problem, and skips a leading byte order mark", async () => {
    const files = new MemoryFiles({ [USER]: '{ not json', [LOCAL]: `\u{FEFF}${JSON.stringify({ permissions: { deny: ['Bash(env)'] } })}` });
    assert.deepEqual(await readDenyRules(JSON_RULES, files, HOME, PROJECT, PLATFORM), [
      { kind: 'unreadable', path: USER, loads: 'always', problem: 'not a JSON object' },
      { kind: 'deny', path: LOCAL, loads: 'always', deny: ['Bash(env)'] },
    ]);
  });

  it('reads every file of a folder the host loads, by name, passing over a name it does not load and a missing folder', async () => {
    const files = new MemoryFiles({
      [join(RULES_FOLDER, 'b.deny')]: 'deny printenv',
      [join(RULES_FOLDER, 'a.deny')]: 'deny env\nallow ls',
      [join(RULES_FOLDER, 'notes.txt')]: 'deny cat',
      [join(RULES_FOLDER, 'c.deny')]: 'deny !',
      [join(PROJECT, 'project.deny')]: 'deny cat',
    });
    assert.deepEqual(await readDenyRules(FOLDER_RULES, files, HOME, PROJECT, PLATFORM), [
      { kind: 'deny', path: join(RULES_FOLDER, 'a.deny'), loads: 'always', deny: ['env'] },
      { kind: 'deny', path: join(RULES_FOLDER, 'b.deny'), loads: 'always', deny: ['printenv'] },
      { kind: 'unreadable', path: join(RULES_FOLDER, 'c.deny'), loads: 'always', problem: 'a rule never ends' },
      { kind: 'deny', path: join(PROJECT, 'project.deny'), loads: 'trusted-project', deny: ['cat'] },
    ]);
    assert.deepEqual(await readDenyRules(FOLDER_RULES, new MemoryFiles({}), HOME, PROJECT, PLATFORM), []);
  });

  it('reads a file two places name once, as when the project folder is the home folder (T6356)', async () => {
    const files = new MemoryFiles({ [USER]: JSON.stringify({ permissions: { deny: ['Bash(env)'] } }) });
    assert.deepEqual(await readDenyRules(JSON_RULES, files, HOME, HOME, PLATFORM), [{ kind: 'deny', path: USER, loads: 'always', deny: ['Bash(env)'] }]);
  });

  it('counts a file one place loads always and another only in a trusted project as always loaded, at its first place (T6356)', async () => {
    const shared = join(HOME, 'shared.deny');
    const twice: HostDenyRules = {
      ...FOLDER_RULES,
      places: () => [
        { kind: 'file', loads: 'trusted-project', path: shared },
        { kind: 'file', loads: 'always', path: join(HOME, 'own.deny') },
        { kind: 'file', loads: 'always', path: shared },
      ],
    };
    const files = new MemoryFiles({ [shared]: 'deny env', [join(HOME, 'own.deny')]: 'deny printenv' });
    assert.deepEqual(await readDenyRules(twice, files, HOME, PROJECT, PLATFORM), [
      { kind: 'deny', path: shared, loads: 'always', deny: ['env'] },
      { kind: 'deny', path: join(HOME, 'own.deny'), loads: 'always', deny: ['printenv'] },
    ]);
  });

  /** Two places naming one file in two spellings, the first only in a trusted project; the files answer both. */
  function twoSpellings(first: string, second: string): { rules: HostDenyRules; files: MemoryFiles } {
    return {
      rules: {
        ...FOLDER_RULES,
        places: () => [
          { kind: 'file', loads: 'trusted-project', path: first },
          { kind: 'file', loads: 'always', path: second },
        ],
      },
      files: new MemoryFiles({ [first]: 'deny env', [second]: 'deny env' }),
    };
  }

  it("reads a file two places spell apart by case or separator once on Windows, at its first spelling, always loaded (T6460)", async () => {
    const { rules, files } = twoSpellings('C:\\Team\\Rules\\own.deny', 'c:/team/rules/OWN.deny');
    assert.deepEqual(await readDenyRules(rules, files, 'C:\\Team', 'C:\\Work', 'win32'), [
      { kind: 'deny', path: 'C:\\Team\\Rules\\own.deny', loads: 'always', deny: ['env'] },
    ]);
  });

  it('reads two paths apart only by case as two files on Linux, whose files tell case apart (T6460)', async () => {
    const { rules, files } = twoSpellings('/people/sam/rules/own.deny', '/people/sam/rules/OWN.deny');
    assert.deepEqual(await readDenyRules(rules, files, '/people/sam', '/work', 'linux'), [
      { kind: 'deny', path: '/people/sam/rules/own.deny', loads: 'trusted-project', deny: ['env'] },
      { kind: 'deny', path: '/people/sam/rules/OWN.deny', loads: 'always', deny: ['env'] },
    ]);
  });
});

describe('jsonSettingsDenyRules', () => {
  it("adds a missing line to the person's own settings, as a JSON list for the setting named", () => {
    assert.equal(JSON_RULES.unreadableDropsAll, false, 'a settings file that is no JSON object is skipped alone');
    assert.deepEqual(
      JSON_RULES.places(HOME, PROJECT).map((place) => place.loads),
      ['always', 'always', 'always'],
    );
    assert.equal(JSON_RULES.addTo(HOME), USER);
    assert.equal(JSON_RULES.howToAdd(USER, ['Bash(env)']), `paste these into the permissions.deny list of ${USER} yourself: ["Bash(env)"]`);
    assert.equal(JSON_RULES.blockRules, undefined);
  });

  it('appends extraPlaces and wires per-file blockRules when options supply them', async () => {
    const managed = join('/etc', 'agent', 'managed-settings.json');
    const rules = jsonSettingsDenyRules(
      { userSettings: (home) => join(home, '.claude', 'settings.json'), folderSettings: () => [] },
      (settings) => PERMISSIONS.read(settings).deny,
      'permissions.deny',
      {
        extraPlaces: () => [{ kind: 'file', path: managed, loads: 'always' }],
        blockRules: (settings, program) =>
          PERMISSIONS.read(settings)
            .deny.filter((rule) => rule.includes(program))
            .map((rule) => ({ setting: 'permissions.deny', rule, effect: 'deny' })),
      },
    );
    assert.deepEqual(
      rules.places(HOME, PROJECT).map((place) => (place.kind === 'file' ? place.path : place.folder)),
      [USER, managed],
    );
    assert.ok(rules.blockRules !== undefined);
    const bom = `\u{FEFF}${JSON.stringify({ permissions: { deny: ['Bash(teamrig queue:*)', 'Bash(env)'] } })}`;
    assert.deepEqual(rules.blockRules(bom, 'teamrig'), {
      ok: true,
      value: [{ setting: 'permissions.deny', rule: 'Bash(teamrig queue:*)', effect: 'deny' }],
    });
    const invalid = rules.blockRules('{ secret-token-value', 'teamrig');
    assert.deepEqual(invalid, { ok: false, problem: 'not a JSON object' });
    const files = new MemoryFiles({ [managed]: JSON.stringify({ permissions: { deny: ['Bash(env)'] } }) });
    assert.deepEqual(await readDenyRules(rules, files, HOME, PROJECT, PLATFORM), [{ kind: 'deny', path: managed, loads: 'always', deny: ['Bash(env)'] }]);
  });
});

describe('missingDenyLines', () => {
  it('counts a line held in any readable file, spaces at either end aside, and keeps the list order', () => {
    const [first, second, ...rest] = LINES;
    assert.ok(first !== undefined && second !== undefined);
    const read = [
      { kind: 'deny', path: USER, loads: 'always', deny: [` ${first} `, ...rest.slice(1)] },
      { kind: 'unreadable', path: SHARED, loads: 'always', problem: 'not a JSON object' },
      { kind: 'deny', path: LOCAL, loads: 'always', deny: ['Bash(git *)'] },
    ] as const;
    assert.deepEqual(missingDenyLines(read, LINES, false), [second, rest[0]]);
  });

  it('misses a line held only in another form, such as the legacy prefix rule', () => {
    const read = [
      { kind: 'deny', path: USER, loads: 'always', deny: LINES.map((line) => (line === 'PowerShell(Get-ChildItem env*)' ? 'PowerShell(Get-ChildItem env:*)' : line)) },
    ] as const;
    assert.deepEqual(missingDenyLines(read, LINES, false), ['PowerShell(Get-ChildItem env*)']);
  });

  it('misses every line when no file is read', () => {
    assert.deepEqual(missingDenyLines([], LINES, false), [...LINES]);
  });

  it('misses every line when one file is unreadable on a host that then drops them all, but not on one that skips it alone', () => {
    const read = [
      { kind: 'deny', path: USER, loads: 'always', deny: LINES },
      { kind: 'unreadable', path: SHARED, loads: 'always', problem: 'a rule never ends' },
    ] as const;
    assert.deepEqual(missingDenyLines(read, LINES, true), [...LINES]);
    assert.deepEqual(missingDenyLines(read, LINES, false), []);
  });

  it("misses every line when the unreadable file is a project's own, as the host drops them all once it trusts the project", () => {
    const read = [
      { kind: 'deny', path: USER, loads: 'always', deny: LINES },
      { kind: 'unreadable', path: SHARED, loads: 'trusted-project', problem: 'a rule never ends' },
    ] as const;
    assert.deepEqual(missingDenyLines(read, LINES, true), [...LINES]);
  });

  it("counts no line held only in a project's own file, which loads only once the person trusts the project", () => {
    const [first, ...rest] = LINES;
    assert.ok(first !== undefined);
    const read = [
      { kind: 'deny', path: USER, loads: 'always', deny: rest },
      { kind: 'deny', path: SHARED, loads: 'trusted-project', deny: [first] },
    ] as const;
    assert.deepEqual(missingDenyLines(read, LINES, false), [first]);
  });

  it('reads the lines that still hold from effective instead of joining each file read, and misses all when it fails', () => {
    const [first, ...rest] = LINES;
    assert.ok(first !== undefined);
    const read = [{ kind: 'deny', path: USER, loads: 'always', deny: [first, ...rest] }] as const;
    assert.deepEqual(missingDenyLines(read, LINES, false, { ok: true, value: rest }), [first]);
    assert.deepEqual(missingDenyLines(read, LINES, false, { ok: true, value: [first, ...rest] }), []);
    assert.deepEqual(missingDenyLines(read, LINES, false, { ok: false, problem: 'unreadable' }), [...LINES]);
  });
});

describe('readEffectiveDenyLines', () => {
  it('passes every placed file text in load order with its place, and is undefined on a host without effective', async () => {
    const files = new MemoryFiles({
      [join(RULES_FOLDER, 'b.deny')]: 'deny printenv',
      [join(RULES_FOLDER, 'a.deny')]: 'deny env',
      [join(PROJECT, 'project.deny')]: 'deny cat',
    });
    const seen: string[] = [];
    const lines = await readEffectiveDenyLines(
      {
        ...FOLDER_RULES,
        effective: (texts) => {
          seen.push(...texts.map(({ place, text }) => `${place.kind}:${place.loads}:${text}`));
          return { ok: true, value: ['env'] };
        },
      },
      files,
      HOME,
      PROJECT,
      PLATFORM,
    );
    assert.deepEqual(lines, { ok: true, value: ['env'] });
    assert.deepEqual(seen, [
      `folder:always:deny env`,
      `folder:always:deny printenv`,
      `file:trusted-project:deny cat`,
    ]);
    assert.equal(await readEffectiveDenyLines(FOLDER_RULES, files, HOME, PROJECT, PLATFORM), undefined);
  });
});

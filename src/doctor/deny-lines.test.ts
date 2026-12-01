import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { jsonSettingsDenyRules, type HostDenyRules } from '../ports/host/index.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { shippedPermissions } from '../testing/shipped-permissions.ts';
import { missingDenyLines, readDenyRules } from './deny-lines.ts';

const HOME = '/u';
const PROJECT = '/w/app';
const USER = join(HOME, '.claude', 'settings.json');
const SHARED = join(PROJECT, '.claude', 'settings.json');
const LOCAL = join(PROJECT, '.claude', 'settings.local.json');
const PERMISSIONS = shippedPermissions();
const LINES = PERMISSIONS.denyLines('linux');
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
  places: () => [{ kind: 'folder', folder: RULES_FOLDER, pathOf: (name) => (name.endsWith('.deny') ? join(RULES_FOLDER, name) : undefined) }],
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
    assert.deepEqual(await readDenyRules(JSON_RULES, files, HOME, PROJECT), [
      { kind: 'deny', path: USER, deny: ['Bash(env)', 'Read(~/.npmrc)'] },
      { kind: 'deny', path: LOCAL, deny: ['Read(//**/.env)'] },
    ]);
  });

  it('reads no lines from a file without permissions, or whose deny is no list', async () => {
    const files = new MemoryFiles({
      [USER]: JSON.stringify({ model: 'opus' }),
      [SHARED]: JSON.stringify({ permissions: { deny: 'Bash(env)' } }),
    });
    assert.deepEqual(await readDenyRules(JSON_RULES, files, HOME, PROJECT), [
      { kind: 'deny', path: USER, deny: [] },
      { kind: 'deny', path: SHARED, deny: [] },
    ]);
  });

  it("marks a file the host cannot read unreadable with the host's problem, and skips a leading byte order mark", async () => {
    const files = new MemoryFiles({ [USER]: '{ not json', [LOCAL]: `\u{FEFF}${JSON.stringify({ permissions: { deny: ['Bash(env)'] } })}` });
    assert.deepEqual(await readDenyRules(JSON_RULES, files, HOME, PROJECT), [
      { kind: 'unreadable', path: USER, problem: 'not a JSON object' },
      { kind: 'deny', path: LOCAL, deny: ['Bash(env)'] },
    ]);
  });

  it('reads every file of a folder the host loads, by name, passing over a name it does not load and a missing folder', async () => {
    const files = new MemoryFiles({
      [join(RULES_FOLDER, 'b.deny')]: 'deny printenv',
      [join(RULES_FOLDER, 'a.deny')]: 'deny env\nallow ls',
      [join(RULES_FOLDER, 'notes.txt')]: 'deny cat',
      [join(RULES_FOLDER, 'c.deny')]: 'deny !',
    });
    assert.deepEqual(await readDenyRules(FOLDER_RULES, files, HOME, PROJECT), [
      { kind: 'deny', path: join(RULES_FOLDER, 'a.deny'), deny: ['env'] },
      { kind: 'deny', path: join(RULES_FOLDER, 'b.deny'), deny: ['printenv'] },
      { kind: 'unreadable', path: join(RULES_FOLDER, 'c.deny'), problem: 'a rule never ends' },
    ]);
    assert.deepEqual(await readDenyRules(FOLDER_RULES, new MemoryFiles({}), HOME, PROJECT), []);
  });
});

describe('jsonSettingsDenyRules', () => {
  it("adds a missing line to the person's own settings, as a JSON list for the setting named", () => {
    assert.equal(JSON_RULES.addTo(HOME), USER);
    assert.equal(JSON_RULES.howToAdd(USER, ['Bash(env)']), `paste these into the permissions.deny list of ${USER} yourself: ["Bash(env)"]`);
  });
});

describe('missingDenyLines', () => {
  it('counts a line held in any readable file, spaces at either end aside, and keeps the list order', () => {
    const [first, second, ...rest] = LINES;
    assert.ok(first !== undefined && second !== undefined);
    const read = [
      { kind: 'deny', path: USER, deny: [` ${first} `, ...rest.slice(1)] },
      { kind: 'unreadable', path: SHARED, problem: 'not a JSON object' },
      { kind: 'deny', path: LOCAL, deny: ['Bash(git *)'] },
    ] as const;
    assert.deepEqual(missingDenyLines(read, LINES), [second, rest[0]]);
  });

  it('misses a line held only in another form, such as the legacy prefix rule', () => {
    const read = [{ kind: 'deny', path: USER, deny: LINES.map((line) => (line === 'PowerShell(Get-ChildItem env*)' ? 'PowerShell(Get-ChildItem env:*)' : line)) }] as const;
    assert.deepEqual(missingDenyLines(read, LINES), ['PowerShell(Get-ChildItem env*)']);
  });

  it('misses every line when no file is read', () => {
    assert.deepEqual(missingDenyLines([], LINES), [...LINES]);
  });
});

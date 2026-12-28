import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import { describe, it } from 'node:test';
import { SecretScanner } from '../core/secrets.ts';
import { fileSecretFindersOf } from '../secret-guard/finders.ts';
import { sha256Of } from '../setup/backup.ts';
import { BUNDLE_FORMAT } from './bundle-format.ts';
import { isCarried, planExport, type ExportAbove, type ExportFile, type ExportHostFolder, type ExportInput, type ExportTeam } from './export-plan.ts';
import type { InventoryEntry } from './inventory.ts';

const FOLDER = '/u/.teamrig/teams/a';

/** Secret-shaped strings are assembled at runtime so none sits in the source for the scrub to flag. */
const join = (...parts: readonly string[]): string => parts.join('');

const INVENTORY: readonly InventoryEntry[] = [
  { path: `${FOLDER}/config.json`, kind: { side: 'team', folder: false } },
  { path: `${FOLDER}/notes`, kind: { side: 'team', folder: true } },
  { path: `${FOLDER}/state/logs`, kind: { side: 'machine', folder: true } },
  { path: `${FOLDER}/state/secret-incidents.jsonl`, kind: { side: 'private', folder: false } },
];

function team(files: readonly ExportFile[], name = 'a', parent: string | undefined = undefined): ExportTeam {
  return { name, parent, folder: FOLDER, inventory: INVENTORY, files };
}

function input(teams: readonly ExportTeam[], extra: Partial<ExportInput> = {}): ExportInput {
  return {
    teams,
    roots: [
      { name: 'kitHome', path: '/u/.teamrig' },
      { name: 'userHome', path: '/u' },
    ],
    platform: 'linux',
    namings: new Map(),
    includePrivate: false,
    skip: [],
    reviewed: [],
    finders: fileSecretFindersOf(['INTERNAL-[0-9]+'], ['^MY_VAULT_']),
    highestId: 42,
    writer: '9.9.9',
    rules: posix,
    ...extra,
  };
}

describe('planExport', () => {
  it('plans team files with their paths tokenized, sized and hashed', () => {
    const plan = planExport(input([team([{ path: `${FOLDER}/config.json`, text: '{"dir":"/u/.teamrig/x","code":"/u/code"}' }])]));
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.files.length, 1);
    const [file] = plan.files;
    assert.ok(file !== undefined);
    const text = '{"dir":"{{tr:kitHome}}/x","code":"{{tr:userHome}}/code"}';
    assert.equal(file.path, 'config.json');
    assert.equal(file.text, text);
    assert.equal(file.size, Buffer.byteLength(text));
    assert.equal(file.sha256, sha256Of(Buffer.from(text)));
    assert.deepEqual(Object.fromEntries(file.tokens), { kitHome: 1, userHome: 1 });
  });

  it('leaves out machine and unknown files, and private ones unless asked, counting each', () => {
    const files: readonly ExportFile[] = [
      { path: `${FOLDER}/state/logs/a.log`, text: 'x' },
      { path: `${FOLDER}/stray.txt`, text: 'x' },
      { path: `${FOLDER}/state/secret-incidents.jsonl`, text: '{}' },
      { path: `${FOLDER}/notes/n.md`, text: 'n' },
    ];
    const plan = planExport(input([team(files)]));
    assert.deepEqual(
      plan.files.map((file) => file.path),
      ['notes/n.md'],
    );
    assert.deepEqual(plan.leftOut.get('a'), { machine: 1, private: 1, unknown: 1, skipped: 0 });
    assert.deepEqual(plan.unknown, [{ team: 'a', path: 'stray.txt' }]);
    const withPrivate = planExport(input([team(files)], { includePrivate: true }));
    assert.deepEqual(
      withPrivate.files.map((file) => file.path),
      ['notes/n.md', 'state/secret-incidents.jsonl'],
    );
  });

  it('refuses an unreadable file unless the owner named it', () => {
    const files: readonly ExportFile[] = [{ path: `${FOLDER}/notes/broken.md`, text: undefined }];
    const refused = planExport(input([team(files)]));
    assert.equal(refused.refusals.length, 1);
    assert.match(refused.refusals[0]?.reason ?? '', /could not be read/);
    const named = planExport(input([team(files)], { skip: [`${FOLDER}/notes/../notes/broken.md`] }));
    assert.deepEqual(named.refusals, []);
    assert.equal(named.leftOut.get('a')?.skipped, 1);
    assert.deepEqual(named.skipped, [{ team: 'a', path: 'notes/broken.md' }]);
    assert.deepEqual(named.unusedSkips, []);
  });

  it('says why a file could not be read when the caller knows (T6781)', () => {
    const files: readonly ExportFile[] = [{ path: `${FOLDER}/notes/synced.md`, text: undefined, unread: 'EIO: i/o error, read' }];
    const refused = planExport(input([team(files)]));
    assert.equal(refused.refusals[0]?.reason, 'could not be read (EIO: i/o error, read); name it in --skip to leave it out, or fix it and export again');
  });

  it('leaves out every file under a named folder before any check, so a secret or a token in it stops nothing', () => {
    const files: readonly ExportFile[] = [
      { path: `${FOLDER}/notes/old/key.md`, text: 'key INTERNAL-1234' },
      { path: `${FOLDER}/notes/old/deep/held.md`, text: '{{tr:kitHome}}' },
      { path: `${FOLDER}/notes/old/deep/broken.md`, text: undefined },
      { path: `${FOLDER}/notes/older.md`, text: 'kept' },
    ];
    const plan = planExport(input([team(files)], { skip: [`${FOLDER}/notes/old`] }));
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(
      plan.files.map((file) => file.path),
      ['notes/older.md'],
    );
    assert.deepEqual(
      plan.skipped.map((file) => file.path),
      ['notes/old/deep/broken.md', 'notes/old/deep/held.md', 'notes/old/key.md'],
    );
    assert.equal(plan.leftOut.get('a')?.skipped, 3);
  });

  it('names each skip no file of any team is at or under, so a mistyped path is caught', () => {
    const files: readonly ExportFile[] = [{ path: `${FOLDER}/notes/n.md`, text: 'n' }];
    const plan = planExport(input([team(files)], { skip: [`${FOLDER}/notes/n.md`, `${FOLDER}/notes/typo.md`, `${FOLDER}/note`] }));
    assert.deepEqual(plan.unusedSkips, [`${FOLDER}/notes/typo.md`, `${FOLDER}/note`]);
  });

  it('refuses a file that held a token before the export, naming its lines', () => {
    const plan = planExport(input([team([{ path: `${FOLDER}/notes/n.md`, text: 'a\n{{tr:kitHome}}' }])]));
    assert.deepEqual(plan.files, []);
    assert.match(plan.refusals[0]?.reason ?? '', /on line 2/);
  });

  it('refuses a file holding a secret, naming its shape and never its text', () => {
    const plan = planExport(input([team([{ path: `${FOLDER}/notes/n.md`, text: 'key INTERNAL-1234' }])]));
    assert.deepEqual(plan.files, []);
    const reason = plan.refusals[0]?.reason ?? '';
    assert.match(reason, /secret pattern from the team config/);
    assert.doesNotMatch(reason, /INTERNAL-1234/);
  });

  it('refuses a file holding a filled password field in a form dump, naming the kind and never the value', () => {
    const value = join('Fq7', 'zLm2', 'Rt8');
    const plan = planExport(input([team([{ path: `${FOLDER}/notes/form.json`, text: join('[{"type":"password","name":"pw","value":"', value, '"}]') }])]));
    assert.deepEqual(plan.files, []);
    const reason = plan.refusals[0]?.reason ?? '';
    assert.match(reason, /value of a password field/);
    assert.doesNotMatch(reason, new RegExp(value));
  });

  it('carries prose naming a secret variable or a password key, which the register text scan refuses (T6722)', () => {
    const prose = [
      'Usage: DB_PASSWORD=x sets the store login',
      'the filter flags env-style keys (DB_PASSWORD=, CLIENT_SECRET=, api_secret=<value>)',
      'the length is confirmed: JWT_SECRET = 64 characters',
      "a login's password: `user` stays in the vault",
    ];
    prose.forEach((line) => assert.ok(new SecretScanner().find(line) !== undefined, line));
    const plan = planExport(input([team(prose.map((text, index) => ({ path: `${FOLDER}/notes/n${index}.md`, text })))]));
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.files.length, prose.length);
  });

  it("still refuses a secret variable's value, the team's own variable names and a quoted literal, naming each shape", () => {
    const value = join('Xk29', 'fjq0Lm', '7Pqa');
    const files: readonly ExportFile[] = [
      { path: `${FOLDER}/notes/env.md`, text: `see: ${join('DB_PASS', 'WORD=', value)}` },
      { path: `${FOLDER}/notes/team.md`, text: join('MY_VAULT_', 'LOGIN=', value) },
      { path: `${FOLDER}/notes/quoted.md`, text: `${join('pass', 'word')}: "${value}"` },
    ];
    const plan = planExport(input([team(files)]));
    assert.deepEqual(plan.files, []);
    assert.deepEqual(
      plan.refusals.map((refusal) => [refusal.path, /\((.+?)\)/.exec(refusal.reason)?.[1]]),
      [
        ['notes/env.md', 'value of a secret variable'],
        ['notes/quoted.md', 'literal value assigned to a secret-like name'],
        ['notes/team.md', 'value of a secret variable'],
      ],
    );
    plan.refusals.forEach((refusal) => assert.doesNotMatch(refusal.reason, new RegExp(value)));
  });

  it("names the secret's line, so a long file needs no search", () => {
    const plan = planExport(input([team([{ path: `${FOLDER}/notes/n.md`, text: 'a\nb\nkey INTERNAL-1234\nc' }])]));
    assert.match(plan.refusals[0]?.reason ?? '', /\) on line 3; move the secret/);
  });

  describe('a file the owner reviewed', () => {
    const NOTE = `${FOLDER}/notes/n.md`;
    // A path rewritten to a token, so the review pins the file as read, not the text the bundle holds.
    const TEXT = 'a\n/u/.teamrig/x\nkey INTERNAL-1234';
    const SHA = sha256Of(Buffer.from(TEXT, 'utf8'));

    it('refuses an unreviewed secret, naming the sha256 a review pins and --reviewed, never the text', () => {
      const reason = planExport(input([team([{ path: NOTE, text: TEXT }])])).refusals[0]?.reason ?? '';
      assert.match(reason, new RegExp(`--reviewed ${NOTE}@${SHA} carries it as it is$`));
      assert.doesNotMatch(reason, /INTERNAL-1234/);
    });

    it('carries it at the reviewed sha256, tokenized, listing what matched and where', () => {
      const plan = planExport(input([team([{ path: NOTE, text: TEXT }])], { reviewed: [{ path: NOTE, sha256: SHA }] }));
      assert.deepEqual(plan.refusals, []);
      assert.deepEqual(
        plan.files.map((file) => [file.path, file.text]),
        [['notes/n.md', 'a\n{{tr:kitHome}}/x\nkey INTERNAL-1234']],
      );
      assert.deepEqual(plan.reviewed, [{ team: 'a', path: 'notes/n.md', description: 'secret pattern from the team config', line: 3, sha256: SHA }]);
      assert.deepEqual(plan.unusedReviews, []);
    });

    it('refuses it again once its bytes changed, naming both hashes', () => {
      const changed = `${TEXT}\nkey INTERNAL-5678`;
      const plan = planExport(input([team([{ path: NOTE, text: changed }])], { reviewed: [{ path: NOTE, sha256: SHA }] }));
      assert.deepEqual(plan.files, []);
      assert.deepEqual(plan.reviewed, []);
      const reason = plan.refusals[0]?.reason ?? '';
      assert.match(reason, new RegExp(`^changed since it was reviewed: --reviewed pins sha256 ${SHA}, its bytes now hash to ${sha256Of(Buffer.from(changed))}`));
      assert.doesNotMatch(reason, /INTERNAL-/);
    });

    it('names a review of a file no secret shape matches, so a stale or mistyped one is caught', () => {
      const plan = planExport(
        input([team([{ path: NOTE, text: 'plain' }])], {
          reviewed: [
            { path: NOTE, sha256: sha256Of(Buffer.from('plain')) },
            { path: `${FOLDER}/notes/typo.md`, sha256: SHA },
          ],
        }),
      );
      assert.deepEqual(plan.unusedReviews, [NOTE, `${FOLDER}/notes/typo.md`]);
      assert.deepEqual(
        plan.files.map((file) => file.path),
        ['notes/n.md'],
      );
    });

    it('carries a reviewed binary file at the sha256 of its bytes', () => {
      const bytes = Uint8Array.from([0x00, 0xff, ...Buffer.from('INTERNAL-1234')]);
      const path = `${FOLDER}/notes/blob.bin`;
      const refused = planExport(input([team([{ path, bytes }])]));
      assert.match(refused.refusals[0]?.reason ?? '', new RegExp(`--reviewed ${path}@${sha256Of(bytes)} `));
      const carried = planExport(input([team([{ path, bytes }])], { reviewed: [{ path, sha256: sha256Of(bytes) }] }));
      assert.deepEqual(carried.refusals, []);
      assert.deepEqual(
        carried.reviewed.map((file) => [file.path, file.line]),
        [['notes/blob.bin', undefined]],
      );
    });

    it('matches the exact file only: a review of its folder carries nothing', () => {
      const plan = planExport(input([team([{ path: NOTE, text: TEXT }])], { reviewed: [{ path: `${FOLDER}/notes`, sha256: SHA }] }));
      assert.deepEqual(plan.files, []);
      assert.equal(plan.refusals.length, 1);
      assert.deepEqual(plan.unusedReviews, [`${FOLDER}/notes`]);
    });
  });

  it('carries a binary file byte for byte, marked binary in the manifest, tokenizing no path in it', () => {
    const bytes = Uint8Array.from([0x89, 0x00, 0xff, ...Buffer.from('/u/.teamrig/x')]);
    const plan = planExport(input([team([{ path: `${FOLDER}/notes/logo.png`, bytes }, { path: `${FOLDER}/notes/a.md`, text: 'a' }])]));
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(
      plan.files.map((file) => [file.path, file.text === undefined, [...file.bytes], file.size, file.sha256]),
      [
        ['notes/a.md', false, [0x61], 1, sha256Of(Buffer.from('a'))],
        ['notes/logo.png', true, [...bytes], bytes.length, sha256Of(bytes)],
      ],
    );
    assert.deepEqual(plan.manifest['tokens'], []);
    assert.deepEqual(plan.manifest['files'], [
      { team: 'a', path: 'notes/a.md', size: 1, sha256: sha256Of(Buffer.from('a')) },
      { team: 'a', path: 'notes/logo.png', size: bytes.length, sha256: sha256Of(bytes), binary: true },
    ]);
  });

  it('refuses a binary file holding a secret in plain ASCII, and leaves out a skipped one', () => {
    const bytes = Uint8Array.from([0x00, 0xff, ...Buffer.from('key INTERNAL-1234'), 0xfe]);
    const refused = planExport(input([team([{ path: `${FOLDER}/notes/blob.bin`, bytes }])]));
    assert.deepEqual(refused.files, []);
    assert.match(refused.refusals[0]?.reason ?? '', /secret pattern from the team config/);
    assert.doesNotMatch(refused.refusals[0]?.reason ?? '', /INTERNAL-1234/);
    const skipped = planExport(input([team([{ path: `${FOLDER}/notes/blob.bin`, bytes }])], { skip: [`${FOLDER}/notes/blob.bin`] }));
    assert.deepEqual([skipped.refusals, skipped.files, skipped.skipped], [[], [], [{ team: 'a', path: 'notes/blob.bin' }]]);
  });

  it('refuses a file outside the team folder', () => {
    const plan = planExport(input([team([{ path: '/u/other/x.md', text: 'x' }])]));
    assert.match(plan.refusals[0]?.reason ?? '', /outside team a's folder/);
  });

  it('lists absolute paths no root covered, with their file and line', () => {
    const plan = planExport(input([team([{ path: `${FOLDER}/notes/n.md`, text: 'ok\nsee /srv/app/log' }])]));
    assert.deepEqual(plan.loosePaths, [{ team: 'a', file: 'notes/n.md', path: '/srv/app/log', line: 2 }]);
  });

  it('writes the manifest: stamp, teams with the tree, highest id, tokens, files and what was left out', () => {
    const plan = planExport(
      input([
        team([{ path: `${FOLDER}/notes/z.md`, text: '/u/.teamrig' }]),
        team([{ path: `${FOLDER}/config.json`, text: '/u/x' }], 'b', 'a'),
      ]),
    );
    assert.deepEqual(plan.manifest['v'], BUNDLE_FORMAT);
    assert.equal(plan.manifest['teamrig'], '9.9.9');
    assert.deepEqual(plan.manifest['teams'], [{ name: 'a' }, { name: 'b', parent: 'a' }]);
    assert.equal(plan.manifest['highestId'], 42);
    assert.deepEqual(plan.manifest['tokens'], ['kitHome', 'userHome']);
    assert.deepEqual(
      plan.manifest['files'],
      plan.files.map((file) => ({ team: file.team, path: file.path, size: file.size, sha256: file.sha256 })),
    );
    assert.deepEqual(
      plan.files.map((file) => `${file.team}/${file.path}`),
      ['a/notes/z.md', 'b/config.json'],
    );
    assert.deepEqual(plan.manifest['leftOut'], { a: { machine: 0, private: 0, unknown: 0, skipped: 0 }, b: { machine: 0, private: 0, unknown: 0, skipped: 0 } });
  });

  it('writes bundle paths with forward slashes on Windows', () => {
    const folder = 'D:\\u\\.teamrig\\teams\\a';
    const windowsTeam: ExportTeam = {
      name: 'a',
      parent: undefined,
      folder,
      inventory: [{ path: `${folder}\\notes`, kind: { side: 'team', folder: true } }],
      files: [{ path: `${folder}\\notes\\deep\\n.md`, text: 'D:\\u\\.teamrig\\x' }],
    };
    const plan = planExport(input([windowsTeam], { rules: win32, platform: 'win32', roots: [{ name: 'kitHome', path: 'D:\\u\\.teamrig' }] }));
    assert.equal(plan.files[0]?.path, 'notes/deep/n.md');
    assert.equal(plan.files[0]?.text, '{{tr:kitHome}}\\x');
  });
});

const MEMORY = '/u/.claude/projects/-u-code-api/memory';

function hostFolder(files: readonly ExportFile[], extra: Partial<ExportHostFolder> = {}): ExportHostFolder {
  return { host: 'claude-code', kind: 'project-memory', project: 'api', folder: MEMORY, files, ...extra };
}

describe('planExport with an AI CLI folder', () => {
  it('plans a host file tokenized, and names it in the manifest with its project', () => {
    const plan = planExport(input([], { hostFolders: [hostFolder([{ path: `${MEMORY}/MEMORY.md`, text: 'see /u/code' }])] }));
    assert.deepEqual(plan.refusals, []);
    const text = 'see {{tr:userHome}}/code';
    assert.deepEqual(plan.hostFiles, [
      {
        host: 'claude-code',
        kind: 'project-memory',
        project: 'api',
        path: 'MEMORY.md',
        text,
        bytes: Uint8Array.from(Buffer.from(text, 'utf8')),
        size: Buffer.byteLength(text),
        sha256: sha256Of(Buffer.from(text)),
        tokens: new Map([['userHome', 1]]),
      },
    ]);
    assert.deepEqual(plan.manifest['hostFiles'], [
      { host: 'claude-code', kind: 'project-memory', project: 'api', path: 'MEMORY.md', size: Buffer.byteLength(text), sha256: sha256Of(Buffer.from(text)) },
    ]);
    assert.deepEqual(plan.manifest['tokens'], ['userHome']);
    assert.deepEqual(plan.hostFolders, [{ place: 'hosts/claude-code/project-memory/api', files: 1, skipped: 0 }]);
  });

  it("leaves the project key out of the manifest for a folder of the person's own", () => {
    const skills = '/u/.claude/skills';
    const folder = hostFolder([{ path: `${skills}/team-x/SKILL.md`, text: 'x' }], { kind: 'team-skill', project: undefined, folder: skills });
    const plan = planExport(input([], { hostFolders: [folder] }));
    assert.deepEqual(plan.manifest['hostFiles'], [
      { host: 'claude-code', kind: 'team-skill', path: 'team-x/SKILL.md', size: 1, sha256: sha256Of(Buffer.from('x')) },
    ]);
    assert.equal(plan.hostFolders[0]?.place, 'hosts/claude-code/team-skill/-');
  });

  it("refuses a host file holding a secret, labelled by its folder's place in the bundle", () => {
    const plan = planExport(input([], { hostFolders: [hostFolder([{ path: `${MEMORY}/notes.md`, text: 'key INTERNAL-1' }])] }));
    assert.deepEqual(plan.hostFiles, []);
    assert.equal(plan.refusals[0]?.team, 'hosts/claude-code/project-memory/api');
    assert.equal(plan.refusals[0]?.path, 'notes.md');
    assert.match(plan.refusals[0]?.reason ?? '', /looks like it holds a secret/);
  });

  it("carries a host file the owner reviewed, as a team's file, its --reviewed entry counted used (T6652)", () => {
    const path = `${MEMORY}/notes.md`;
    const sha256 = sha256Of(Buffer.from('key INTERNAL-1', 'utf8'));
    const plan = planExport(input([], { hostFolders: [hostFolder([{ path, text: 'key INTERNAL-1' }])], reviewed: [{ path, sha256 }] }));
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(
      plan.hostFiles.map((file) => file.path),
      ['notes.md'],
    );
    assert.deepEqual(plan.reviewed, [{ team: 'hosts/claude-code/project-memory/api', path: 'notes.md', description: 'secret pattern from the team config', line: 1, sha256 }]);
    assert.deepEqual(plan.unusedReviews, []);
  });

  it("carries a root's folder name as a host names it, by the naming the caller passes", () => {
    const namings = new Map([['claude-code', (path: string) => path.replace(/[^A-Za-z0-9]/g, '-')]]);
    const roots = [{ name: 'project:api', path: '/u/code/api' }];
    const plan = planExport(input([], { roots, namings, hostFolders: [hostFolder([{ path: `${MEMORY}/m.md`, text: 'see -u-code-api' }])] }));
    assert.equal(plan.hostFiles[0]?.text, 'see {{tr:project:api|folder:claude-code}}');
  });

  it("joins host tokens with the teams' tokens in the manifest", () => {
    const plan = planExport(
      input([team([{ path: `${FOLDER}/notes/n.md`, text: '/u/.teamrig/x' }])], { hostFolders: [hostFolder([{ path: `${MEMORY}/m.md`, text: '/u/code' }])] }),
    );
    assert.deepEqual(plan.manifest['tokens'], ['kitHome', 'userHome']);
  });

  for (const project of ['-', '..', '.hidden', 'a/b', 'a\\b', '']) {
    it(`refuses the project name ${JSON.stringify(project)}, which is no plain folder name`, () => {
      const plan = planExport(input([], { hostFolders: [hostFolder([{ path: `${MEMORY}/m.md`, text: 'm' }], { project })] }));
      assert.deepEqual(plan.hostFiles, []);
      assert.match(plan.refusals[0]?.reason ?? '', /is no plain folder name/);
    });
  }

  it('skips a host file --skip names, counting and listing it, and refuses an unreadable one not named', () => {
    const files: readonly ExportFile[] = [{ path: `${MEMORY}/broken.md`, text: undefined }];
    const refused = planExport(input([], { hostFolders: [hostFolder(files)] }));
    assert.match(refused.refusals[0]?.reason ?? '', /could not be read; name it in --skip/);
    const named = planExport(input([], { hostFolders: [hostFolder(files)], skip: [`${MEMORY}/broken.md`] }));
    assert.deepEqual(named.refusals, []);
    assert.deepEqual(named.unusedSkips, []);
    assert.deepEqual(named.skipped, [{ team: 'hosts/claude-code/project-memory/api', path: 'broken.md' }]);
    assert.deepEqual(named.hostFolders, [{ place: 'hosts/claude-code/project-memory/api', files: 0, skipped: 1 }]);
  });

  it('counts a --skip entry only a host file is under as used', () => {
    const plan = planExport(
      input([team([{ path: `${FOLDER}/notes/n.md`, text: 'n' }])], { hostFolders: [hostFolder([{ path: `${MEMORY}/m.md`, text: 'm' }])], skip: [MEMORY] }),
    );
    assert.deepEqual(plan.unusedSkips, []);
    assert.deepEqual(plan.hostFiles, []);
    assert.equal(plan.files.length, 1);
  });

  it("refuses a binary host file, since an AI CLI's file goes in only as text", () => {
    const plan = planExport(input([], { hostFolders: [hostFolder([{ path: `${MEMORY}/m.bin`, bytes: Uint8Array.from([0xff, 0xfe, 0x00]) }])] }));
    assert.deepEqual(plan.hostFiles, []);
    assert.match(plan.refusals[0]?.reason ?? '', /is no UTF-8 text, and an AI CLI's file goes in only as text; name it in --skip/);
  });

  it('refuses a host file outside its folder', () => {
    const plan = planExport(input([], { hostFolders: [hostFolder([{ path: '/u/elsewhere/m.md', text: 'm' }])] }));
    assert.match(plan.refusals[0]?.reason ?? '', /outside the claude-code folder/);
  });

  it('lists a loose path in a host file under its place', () => {
    const plan = planExport(input([], { hostFolders: [hostFolder([{ path: `${MEMORY}/m.md`, text: 'see /srv/x' }])] }));
    assert.deepEqual(plan.loosePaths, [{ team: 'hosts/claude-code/project-memory/api', file: 'm.md', path: '/srv/x', line: 1 }]);
  });
});

describe('planExport with a team above that stays behind (T5979)', () => {
  const HOME = '/u/.teamrig/teams/top';
  const RULES = `${HOME}/rules.md`;
  const CONFIG = `${HOME}/config.json`;
  const CONTEXT_TEXT = '{\n  "ruleConflicts": [],\n  "budget": {\n    "account": "main"\n  }\n}\n';

  function above(extra: Partial<ExportAbove> = {}): ExportAbove {
    return {
      name: 'top',
      parent: undefined,
      rules: { path: RULES, text: 'Read /u/code/README.md first.\n' },
      config: { path: CONFIG, text: '{"sessions":["lead"],"budget":{"account":"main"}}\n' },
      context: { ruleConflicts: [], budget: { account: 'main' } },
      ...extra,
    };
  }

  it('plans its rules and its context tokenized, and names both in the manifest', () => {
    const plan = planExport(input([team([])], { above: [above(), above({ name: 'mid', parent: 'top', rules: undefined })] }));
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(
      plan.above.map(({ name, parent, files }) => ({ name, parent, files: files.map((file) => [file.path, file.text]) })),
      [
        { name: 'top', parent: undefined, files: [['rules.md', 'Read {{tr:userHome}}/code/README.md first.\n'], ['context.json', CONTEXT_TEXT]] },
        { name: 'mid', parent: 'top', files: [['context.json', CONTEXT_TEXT]] },
      ],
    );
    const [top, mid] = plan.above.map(({ files }) => files.map(({ path, size, sha256 }) => ({ path, size, sha256 })));
    assert.deepEqual(plan.manifest['above'], [
      { name: 'top', files: top },
      { name: 'mid', parent: 'top', files: mid },
    ]);
    assert.deepEqual(plan.manifest['tokens'], ['userHome']);
  });

  it('writes an empty list when no team stays behind', () => {
    assert.deepEqual(planExport(input([team([])])).manifest['above'], []);
  });

  it('leaves out the one file --skip names, the context by its config file, and keeps the team in the manifest', () => {
    const noRules = planExport(input([team([])], { above: [above()], skip: [RULES] }));
    assert.deepEqual(noRules.above[0]?.files.map((file) => file.path), ['context.json']);
    assert.deepEqual(noRules.skipped, [{ team: 'above/top', path: 'rules.md' }]);
    const noContext = planExport(input([team([])], { above: [above()], skip: [CONFIG] }));
    assert.deepEqual(noContext.above[0]?.files.map((file) => file.path), ['rules.md']);
    const neither = planExport(input([team([])], { above: [above()], skip: [HOME] }));
    assert.deepEqual(neither.manifest['above'], [{ name: 'top', files: [] }]);
    assert.deepEqual(neither.unusedSkips, []);
  });

  it('refuses a secret in its rules, and carries them once reviewed', () => {
    const text = 'the key is INTERNAL-1234\n';
    const held = above({ rules: { path: RULES, text } });
    const refused = planExport(input([team([])], { above: [held] }));
    assert.deepEqual(refused.refusals.map((refusal) => [refusal.team, refusal.path]), [['above/top', 'rules.md']]);
    assert.doesNotMatch(refused.refusals[0]?.reason ?? '', /INTERNAL-1234/);
    const carried = planExport(input([team([])], { above: [held], reviewed: [{ path: RULES, sha256: sha256Of(Buffer.from(text)) }] }));
    assert.deepEqual(carried.refusals, []);
    assert.deepEqual(carried.reviewed.map((file) => [file.team, file.path]), [['above/top', 'rules.md']]);
  });

  it("pins a review of its context to its config file's bytes, which the owner can hash", () => {
    const text = '{"ruleConflicts":[{"reason":"INTERNAL-1234"}]}';
    const held = above({ config: { path: CONFIG, text }, context: { ruleConflicts: [{ reason: 'INTERNAL-1234' }] } });
    const sha256 = sha256Of(Buffer.from(text));
    const refused = planExport(input([team([])], { above: [held] }));
    const reason = refused.refusals[0]?.reason ?? '';
    assert.ok(reason.includes(`--reviewed ${CONFIG}@${sha256} `), reason);
    assert.deepEqual(planExport(input([team([])], { above: [held], reviewed: [{ path: CONFIG, sha256 }] })).refusals, []);
  });

  it('refuses a file of it that could not be read or is no text', () => {
    const broken = above({ rules: { path: RULES, text: undefined, unread: 'EIO: i/o error, read' }, config: { path: CONFIG, bytes: Uint8Array.from([0xff]) } });
    const plan = planExport(input([team([])], { above: [broken] }));
    assert.deepEqual(plan.refusals.map((refusal) => refusal.path), ['context.json', 'rules.md']);
    assert.match(plan.refusals[0]?.reason ?? '', /no UTF-8 text/);
    assert.match(plan.refusals[1]?.reason ?? '', /could not be read \(EIO/);
  });

  it('lists a loose path in its rules under its place', () => {
    const plan = planExport(input([team([])], { above: [above({ rules: { path: RULES, text: 'see /srv/app/log' } })] }));
    assert.deepEqual(plan.loosePaths, [{ team: 'above/top', file: 'rules.md', path: '/srv/app/log', line: 1 }]);
  });
});

describe('isCarried', () => {
  it('carries every file when the folder names no prefixes, and none for an empty list', () => {
    assert.equal(isCarried('/s', '/s/mine/SKILL.md', undefined, posix), true);
    assert.equal(isCarried('/s', '/s/team-x/SKILL.md', [], posix), false);
  });

  it('carries a file whose first name below the folder starts with a prefix', () => {
    assert.equal(isCarried('/s', '/s/team-x/SKILL.md', ['team-', 'lead-'], posix), true);
    assert.equal(isCarried('/s', '/s/mine/team-x.md', ['team-'], posix), false);
    assert.equal(isCarried('/s', '/other/team-x/SKILL.md', ['team-'], posix), false);
  });

  it('reads Windows paths with backslashes', () => {
    assert.equal(isCarried('C:\\s', 'C:\\s\\lead-a\\SKILL.md', ['lead-'], win32), true);
    assert.equal(isCarried('C:\\s', 'C:\\s\\mine\\SKILL.md', ['lead-'], win32), false);
  });
});

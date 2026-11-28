import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sha256Of } from '../setup/backup.ts';
import { bundleFilePath } from './bundle-format.ts';
import type { BundleManifest, ManifestFile, ManifestTeam } from './bundle-manifest.ts';
import { planImport, type BundleEntry, type ImportInput, type ImportPlan } from './import-plan.ts';

interface Bundled {
  readonly team: string;
  readonly path: string;
  readonly text: string;
}

function manifestFile(file: Bundled): ManifestFile {
  const bytes = Buffer.from(file.text, 'utf8');
  return { team: file.team, path: file.path, size: bytes.length, sha256: sha256Of(bytes) };
}

function entryOf(file: Bundled): BundleEntry {
  return { path: bundleFilePath(file.team, file.path), kind: 'file', text: file.text };
}

const TEAMS: readonly ManifestTeam[] = [
  { name: 'a', parent: 'top' },
  { name: 'b', parent: 'a' },
];

const FILES: readonly Bundled[] = [
  { team: 'a', path: 'config.json', text: '{"home":"{{tr:kitHome|json}}"}' },
  { team: 'b', path: 'notes/n.md', text: 'see {{tr:team:a}}/rules.md' },
];

function manifest(files: readonly Bundled[] = FILES, extra: Partial<BundleManifest> = {}): BundleManifest {
  return { format: 1, writer: '9.9.9', teams: TEAMS, highestId: 42, tokens: ['kitHome', 'team:a'], files: files.map(manifestFile), ...extra };
}

function input(extra: Partial<ImportInput> = {}): ImportInput {
  return {
    manifest: manifest(),
    entries: FILES.map(entryOf),
    teamsHere: ['solo'],
    kitHome: '/w/.teamrig',
    userHome: '/w',
    platform: 'linux',
    folderOf: (team) => `/w/.teamrig/teams/${team}`,
    layout: new Map(),
    map: new Map(),
    ...extra,
  };
}

function reasons(plan: ImportPlan): string[] {
  return plan.refusals.map((refusal) => `${refusal.subject}: ${refusal.reason}`);
}

describe('planImport', () => {
  it('resolves each token for this machine and lands each file under its team folder', () => {
    const plan = planImport(input());
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.highestId, 42);
    assert.deepEqual(
      plan.files.map((file) => [file.target, file.text]),
      [
        ['/w/.teamrig/teams/a/config.json', '{"home":"/w/.teamrig"}'],
        ['/w/.teamrig/teams/b/notes/n.md', 'see /w/.teamrig/teams/a/rules.md'],
      ],
    );
    const first = plan.files[0];
    assert.ok(first !== undefined);
    assert.equal(first.size, Buffer.byteLength(first.text));
    assert.equal(first.sha256, sha256Of(Buffer.from(first.text)));
    assert.deepEqual(plan.tokens, [
      { name: 'kitHome', path: '/w/.teamrig', from: 'machine' },
      { name: 'team:a', path: '/w/.teamrig/teams/a', from: 'team' },
    ]);
  });

  it('writes a Windows target with backslashes and a json token with escaped ones', () => {
    const plan = planImport(input({ platform: 'win32', kitHome: 'D:\\w\\.teamrig', folderOf: (team) => `D:\\w\\.teamrig\\teams\\${team}` }));
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(plan.files[0], { ...plan.files[0], target: 'D:\\w\\.teamrig\\teams\\a\\config.json', text: '{"home":"D:\\\\w\\\\.teamrig"}' });
  });

  it('keeps the bundle tree and makes a team whose parent stayed behind a root', () => {
    const plan = planImport(input());
    assert.deepEqual(
      plan.teams.map((team) => [team.name, team.parent, team.bundleParent, team.madeRoot]),
      [
        ['a', undefined, 'top', true],
        ['b', 'a', 'a', false],
      ],
    );
  });

  it('takes the owner layout: a root, or a parent already in this home', () => {
    const plan = planImport(input({ layout: new Map([['a', 'solo'], ['b', undefined]]) }));
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(
      plan.teams.map((team) => [team.name, team.parent, team.madeRoot]),
      [
        ['a', 'solo', false],
        ['b', undefined, true],
      ],
    );
  });

  it('refuses a layout naming a team not bundled, a parent nowhere, or a cycle', () => {
    assert.deepEqual(reasons(planImport(input({ layout: new Map([['zz', undefined]]) }))), ['--layout zz: names a team the bundle does not hold']);
    assert.deepEqual(reasons(planImport(input({ layout: new Map([['a', 'gone']]) }))), [
      '--layout a: puts it under gone, a team neither imported nor in this home',
    ]);
    assert.deepEqual(reasons(planImport(input({ layout: new Map([['a', 'b']]) }))), [
      'team a: sits under itself in the new layout',
      'team b: sits under itself in the new layout',
    ]);
    assert.deepEqual(reasons(planImport(input({ layout: new Map([['a', 'a']]) }))), ['team a: sits under itself in the new layout']);
  });

  it('refuses a team that already exists here', () => {
    assert.deepEqual(reasons(planImport(input({ teamsHere: ['b'] }))), ['team b: already exists in this home; remove or rename it first']);
  });

  it('refuses a link, an odd entry and a file the manifest does not list', () => {
    const entries: BundleEntry[] = [
      ...FILES.map(entryOf),
      { path: 'teams/a/link', kind: 'link', text: undefined },
      { path: 'teams/a/pipe', kind: 'other', text: undefined },
      { path: 'teams/a/extra.md', kind: 'file', text: 'x' },
    ];
    assert.deepEqual(reasons(planImport(input({ entries }))), [
      'teams/a/link: is a link or junction; a bundle holds only plain files',
      'teams/a/pipe: is neither a plain file nor a folder',
      'teams/a/extra.md: is not in the manifest; the bundle was changed after its export',
    ]);
  });

  it('refuses a missing, unreadable or changed file', () => {
    const [config, note] = FILES.map(entryOf);
    assert.ok(config !== undefined && note !== undefined);
    assert.deepEqual(reasons(planImport(input({ entries: [note] }))), ['teams/a/config.json: is in the manifest but not in the bundle folder']);
    assert.deepEqual(reasons(planImport(input({ entries: [{ ...config, text: undefined }, note] }))), ['teams/a/config.json: could not be read']);
    const changed = config.text?.replace('json', 'slash');
    assert.deepEqual(reasons(planImport(input({ entries: [{ ...config, text: changed }, note] }))), [
      'teams/a/config.json: differs from the size or sha256 the manifest records; the bundle was changed after its export',
    ]);
  });

  it('refuses once per token with no path here, naming the first file and the map flag', () => {
    const files: Bundled[] = [
      { team: 'a', path: 'one.md', text: '{{tr:project:app}} and {{tr:project:app|slash}}' },
      { team: 'b', path: 'two.md', text: '{{tr:project:app}}' },
    ];
    const plan = planImport(input({ manifest: manifest(files, { tokens: ['project:app'] }), entries: files.map(entryOf) }));
    assert.deepEqual(reasons(plan), ['token project:app: has no path on this machine (first in teams/a/one.md); give one with --map project:app=<path>']);
  });

  it('takes a mapped project path, and lets a map override a machine default', () => {
    const files: Bundled[] = [{ team: 'a', path: 'one.md', text: '{{tr:project:app|slash}} {{tr:userHome}}' }];
    const map = new Map([
      ['project:app', '/w/src/app'],
      ['userHome', '/w/other'],
    ]);
    const plan = planImport(input({ manifest: manifest(files, { tokens: ['project:app', 'userHome'] }), entries: files.map(entryOf), map }));
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.files[0]?.text, '/w/src/app /w/other');
    assert.deepEqual(
      plan.tokens.map((token) => [token.name, token.from]),
      [
        ['project:app', 'map'],
        ['userHome', 'map'],
      ],
    );
  });

  it('refuses a map entry that is no token, not carried, or not absolute', () => {
    const map = new Map([
      ['bogus', '/w/x'],
      ['project:none', '/w/x'],
      ['kitHome', 'relative/x'],
    ]);
    assert.deepEqual(reasons(planImport(input({ map }))), [
      '--map bogus: is no token name (kitHome, userHome, project:<name> or team:<name>)',
      '--map project:none: names a token the bundle does not carry',
      '--map kitHome: maps to relative/x, which is no absolute path on this machine',
    ]);
  });

  it('resolves a team token for a team already in this home, and refuses one for a team nowhere', () => {
    const files: Bundled[] = [{ team: 'a', path: 'one.md', text: '{{tr:team:solo}} {{tr:team:gone}}' }];
    const plan = planImport(input({ manifest: manifest(files, { tokens: ['team:solo', 'team:gone'] }), entries: files.map(entryOf) }));
    assert.equal(plan.files[0]?.text, '/w/.teamrig/teams/solo {{tr:team:gone}}');
    assert.deepEqual(reasons(plan), ['token team:gone: has no path on this machine (first in teams/a/one.md); give one with --map team:gone=<path>']);
  });
});

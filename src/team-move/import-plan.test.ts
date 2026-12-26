import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sha256Of } from '../setup/backup.ts';
import { bundleAbovePath, bundleFilePath } from './bundle-format.ts';
import type { BundleManifest, ManifestAbove, ManifestFile, ManifestTeam } from './bundle-manifest.ts';
import { planImport, resolvedEntry, type BundleEntry, type ImportInput, type ImportPlan } from './import-plan.ts';

interface Bundled {
  readonly team: string;
  readonly path: string;
  readonly text: string;
}

function manifestFile(file: Bundled): ManifestFile {
  const bytes = Buffer.from(file.text, 'utf8');
  return { team: file.team, path: file.path, size: bytes.length, sha256: sha256Of(bytes), binary: false };
}

function entryOf(file: Bundled): BundleEntry {
  return { path: bundleFilePath(file.team, file.path), kind: 'file', bytes: Buffer.from(file.text, 'utf8') };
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
  return { format: 1, writer: '9.9.9', teams: TEAMS, highestId: 42, tokens: ['kitHome', 'team:a'], files: files.map(manifestFile), hostFiles: [], above: [], ...extra };
}

function input(extra: Partial<ImportInput> = {}): ImportInput {
  return {
    manifest: manifest(),
    entries: FILES.map(entryOf),
    teamsHere: ['solo'],
    kitHome: '/w/.teamrig',
    userHome: '/w',
    platform: 'linux',
    namings: new Map(),
    folderOf: (team) => `/w/.teamrig/teams/${team}`,
    layout: new Map(),
    map: new Map(),
    ...extra,
  };
}

/** The team above `a` that stayed behind, with the files given, and the bundle entries that hold them. */
function aboveTop(texts: Readonly<Record<string, string>>): { readonly above: readonly ManifestAbove[]; readonly entries: readonly BundleEntry[] } {
  const files = Object.entries(texts).map(([path, text]) => ({ path, bytes: Buffer.from(text, 'utf8') }));
  return {
    above: [{ name: 'top', parent: undefined, files: files.map(({ path, bytes }) => ({ path, size: bytes.length, sha256: sha256Of(bytes) })) }],
    entries: files.map(({ path, bytes }) => ({ path: bundleAbovePath('top', path), kind: 'file', bytes })),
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
    assert.equal(first.size, first.bytes.length);
    assert.equal(Buffer.from(first.bytes).toString('utf8'), first.text);
    assert.equal(first.sha256, sha256Of(first.bytes));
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
      { path: 'teams/a/link', kind: 'link', bytes: undefined },
      { path: 'teams/a/pipe', kind: 'other', bytes: undefined },
      { path: 'teams/a/extra.md', kind: 'file', bytes: Buffer.from('x') },
    ];
    assert.deepEqual(reasons(planImport(input({ entries }))), [
      'teams/a/link: is a link or junction; a bundle holds only plain files',
      'teams/a/pipe: is neither a plain file nor a folder',
      'teams/a/extra.md: is not in the manifest; the bundle was changed after its export',
    ]);
  });

  it("takes an AI CLI's file the manifest lists as a listed entry, and refuses one it does not", () => {
    const skill = { host: 'cli', kind: 'team-skill', project: undefined, path: 'a-ship/SKILL.md', size: 1, sha256: '0'.repeat(64) } as const;
    const entries: BundleEntry[] = [
      ...FILES.map(entryOf),
      { path: 'hosts/cli/team-skill/-/a-ship/SKILL.md', kind: 'file', bytes: Buffer.from('x') },
      { path: 'hosts/cli/team-skill/-/b-other/SKILL.md', kind: 'file', bytes: Buffer.from('y') },
    ];
    assert.deepEqual(reasons(planImport(input({ manifest: manifest(FILES, { hostFiles: [skill] }), entries }))), [
      'hosts/cli/team-skill/-/b-other/SKILL.md: is not in the manifest; the bundle was changed after its export',
    ]);
  });

  it('reads the rules and context of a team above that stayed behind, and writes no file of it (T5979)', () => {
    const { above, entries } = aboveTop({ 'rules.md': 'home {{tr:kitHome}}', 'context.json': '{"home":"{{tr:kitHome|json}}"}' });
    const plan = planImport(input({ manifest: manifest(FILES, { above }), entries: [...FILES.map(entryOf), ...entries] }));
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(plan.above, [{ name: 'top', parent: undefined, rules: 'home /w/.teamrig', context: '{"home":"/w/.teamrig"}' }]);
    assert.deepEqual(plan.files.map((file) => file.team), ['a', 'b']);
  });

  it('keeps a team above whose files were left out of the bundle, with neither text (T5979)', () => {
    const { above } = aboveTop({});
    const plan = planImport(input({ manifest: manifest(FILES, { above }) }));
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(plan.above, [{ name: 'top', parent: undefined, rules: undefined, context: undefined }]);
  });

  it('refuses a file of a team above that is unlisted, missing or changed (T5979)', () => {
    const { above, entries } = aboveTop({ 'rules.md': 'rules' });
    const missing = planImport(input({ manifest: manifest(FILES, { above }) }));
    assert.deepEqual(reasons(missing), ['above/top/rules.md: is in the manifest but not in the bundle folder']);
    const unlisted = planImport(input({ entries: [...FILES.map(entryOf), ...entries] }));
    assert.deepEqual(reasons(unlisted), ['above/top/rules.md: is not in the manifest; the bundle was changed after its export']);
    const changed = entries.map((entry): BundleEntry => ({ ...entry, bytes: Buffer.from('other', 'utf8') }));
    const plan = planImport(input({ manifest: manifest(FILES, { above }), entries: [...FILES.map(entryOf), ...changed] }));
    assert.deepEqual(reasons(plan), ['above/top/rules.md: differs from the size or sha256 the manifest records; the bundle was changed after its export']);
  });

  it('refuses a token once when a team file and a file of a team above both name it (T5979)', () => {
    const files: readonly Bundled[] = [{ team: 'a', path: 'notes/n.md', text: '{{tr:team:top}}/x' }];
    const { above, entries } = aboveTop({ 'rules.md': 'see {{tr:team:top}}/y' });
    const plan = planImport(input({ manifest: manifest(files, { above, tokens: ['team:top'] }), entries: [...files.map(entryOf), ...entries] }));
    assert.deepEqual(reasons(plan), ['token team:top: has no path on this machine (first in teams/a/notes/n.md); give one with --map team:top=<path>']);
  });

  it('refuses a missing, unreadable or changed file', () => {
    const [config, note] = FILES.map(entryOf);
    assert.ok(config !== undefined && note !== undefined);
    assert.deepEqual(reasons(planImport(input({ entries: [note] }))), ['teams/a/config.json: is in the manifest but not in the bundle folder']);
    assert.deepEqual(reasons(planImport(input({ entries: [{ ...config, bytes: undefined }, note] }))), ['teams/a/config.json: could not be read']);
    const changed = Buffer.from(Buffer.from(config.bytes ?? []).toString('utf8').replace('json', 'slash'), 'utf8');
    assert.deepEqual(reasons(planImport(input({ entries: [{ ...config, bytes: changed }, note] }))), [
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

  it("writes a host's folder name for the new path by the naming given, and refuses one of a host with none", () => {
    const files: Bundled[] = [
      { team: 'a', path: 'one.md', text: 'at {{tr:kitHome|folder:cli}}-x' },
      { team: 'b', path: 'two.md', text: 'at {{tr:kitHome|folder:gone}}' },
    ];
    const namings = new Map([['cli', (path: string) => path.replaceAll('/', '-')]]);
    const plan = planImport(input({ manifest: manifest(files, { tokens: ['kitHome'] }), entries: files.map(entryOf), namings }));
    assert.equal(plan.files.find((file) => file.path === 'one.md')?.text, 'at -w-.teamrig-x');
    assert.deepEqual(reasons(plan), ['folder names of gone: are tokens this teamrig cannot write: gone names no folder here (first in teams/b/two.md); update teamrig']);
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

  it('carries a binary file byte for byte, resolving no token in it', () => {
    // A token-shaped run inside a binary file stays as it is: rewriting bytes would break the file.
    const bytes = Uint8Array.from([0x00, 0xff, ...Buffer.from('{{tr:kitHome}}'), 0xfe]);
    const file: ManifestFile = { team: 'a', path: 'logo.png', size: bytes.length, sha256: sha256Of(bytes), binary: true };
    const plan = planImport(input({ manifest: manifest([], { tokens: [], files: [file] }), entries: [{ path: 'teams/a/logo.png', kind: 'file', bytes }] }));
    assert.deepEqual(plan.refusals, []);
    assert.deepEqual(
      plan.files.map((planned) => [planned.target, planned.text, [...planned.bytes], planned.sha256]),
      [['/w/.teamrig/teams/a/logo.png', undefined, [...bytes], sha256Of(bytes)]],
    );
  });

  it('refuses a file the manifest carries as text whose bytes are no UTF-8', () => {
    const bytes = Uint8Array.from([0x61, 0xff, 0x62]);
    const file: ManifestFile = { team: 'a', path: 'notes.md', size: bytes.length, sha256: sha256Of(bytes), binary: false };
    const plan = planImport(input({ manifest: manifest([], { tokens: [], files: [file] }), entries: [{ path: 'teams/a/notes.md', kind: 'file', bytes }] }));
    assert.deepEqual(reasons(plan), ['teams/a/notes.md: is no UTF-8 text, but the manifest carries it as text']);
    assert.deepEqual(plan.files, []);
  });
});

describe('resolvedEntry', () => {
  const text = 'at {{tr:kitHome}} and {{tr:team:gone}}';
  const bytes = Uint8Array.from(Buffer.from(text, 'utf8'));
  const recorded = { size: bytes.length, sha256: sha256Of(bytes) };
  const entries = new Map<string, BundleEntry>([['x/one.md', { path: 'x/one.md', kind: 'file', bytes }]]);

  it('resolves the tokens it has paths for, with the new bytes, size and sha256, and names the rest', () => {
    const resolved = resolvedEntry(entries, 'x/one.md', recorded, new Map([['kitHome', '/w/.teamrig']]), 'linux', new Map());
    const out = 'at /w/.teamrig and {{tr:team:gone}}';
    const outBytes = Uint8Array.from(Buffer.from(out, 'utf8'));
    assert.deepEqual(resolved, { text: out, bytes: outBytes, size: outBytes.length, sha256: sha256Of(outBytes), unmapped: ['team:gone'], unnamed: [] });
  });

  it('carries a binary entry as its bytes, unresolved', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0xff]);
    const binary = new Map<string, BundleEntry>([['x/a.png', { path: 'x/a.png', kind: 'file', bytes: png }]]);
    const at = { size: png.length, sha256: sha256Of(png), binary: true };
    assert.deepEqual(resolvedEntry(binary, 'x/a.png', at, new Map(), 'linux', new Map()), { text: undefined, bytes: png, size: png.length, sha256: sha256Of(png), unmapped: [], unnamed: [] });
    assert.deepEqual(resolvedEntry(binary, 'x/a.png', { size: at.size, sha256: at.sha256 }, new Map(), 'linux', new Map()), { problem: 'is no UTF-8 text, but the manifest carries it as text' });
  });

  it('names the problem of a missing or unreadable entry', () => {
    assert.deepEqual(resolvedEntry(entries, 'x/two.md', recorded, new Map(), 'linux', new Map()), { problem: 'is in the manifest but not in the bundle folder' });
    const unread = new Map<string, BundleEntry>([['x/one.md', { path: 'x/one.md', kind: 'file', bytes: undefined }]]);
    assert.deepEqual(resolvedEntry(unread, 'x/one.md', recorded, new Map(), 'linux', new Map()), { problem: 'could not be read' });
  });

  it('says why an entry could not be read when the caller knows (T6781)', () => {
    const unread = new Map<string, BundleEntry>([['x/one.md', { path: 'x/one.md', kind: 'file', bytes: undefined, unread: 'EIO: i/o error, read' }]]);
    assert.deepEqual(resolvedEntry(unread, 'x/one.md', recorded, new Map(), 'linux', new Map()), { problem: 'could not be read (EIO: i/o error, read)' });
  });

  it('names the problem of a changed entry', () => {
    assert.deepEqual(resolvedEntry(entries, 'x/one.md', { ...recorded, size: recorded.size + 1 }, new Map(), 'linux', new Map()), {
      problem: 'differs from the size or sha256 the manifest records; the bundle was changed after its export',
    });
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HostMoveKind } from '../ports/host/move-files.ts';
import { sha256Of } from '../setup/backup.ts';
import { bundleHostFilePath } from './bundle-format.ts';
import type { ManifestHostFile } from './bundle-manifest.ts';
import { planHostImport, type HostImportInput, type HostImportPlan, type HostPlaces } from './import-host-plan.ts';
import type { BundleEntry } from './import-plan.ts';

interface BundledHostFile {
  readonly host: string;
  readonly kind: HostMoveKind;
  readonly project: string | undefined;
  readonly path: string;
  readonly text: string;
}

function manifestFile(file: BundledHostFile): ManifestHostFile {
  const bytes = Buffer.from(file.text, 'utf8');
  return { host: file.host, kind: file.kind, project: file.project, path: file.path, size: bytes.length, sha256: sha256Of(bytes) };
}

function entryOf(file: BundledHostFile): BundleEntry {
  return { path: bundleHostFilePath(file.host, file.kind, file.project, file.path), kind: 'file', bytes: Buffer.from(file.text, 'utf8') };
}

const MEMORY: BundledHostFile = { host: 'cli', kind: 'project-memory', project: 'app', path: 'notes/MEMORY.md', text: 'see {{tr:team:a}}/rules.md' };
const SKILL: BundledHostFile = { host: 'cli', kind: 'team-skill', project: undefined, path: 'a-ship/SKILL.md', text: 'ship it' };

const PLACES: HostPlaces = {
  kind: 'folders',
  folders: [
    { kind: 'project-memory', project: 'app', folder: '/w/.cli/projects/app', namePrefixes: undefined },
    { kind: 'team-skill', project: undefined, folder: '/w/.cli/skills', namePrefixes: ['a-'] },
  ],
};

function input(files: readonly BundledHostFile[] = [MEMORY, SKILL], extra: Partial<HostImportInput> = {}): HostImportInput {
  return {
    plan: { tokens: [{ name: 'team:a', path: '/w/.teamrig/teams/a', from: 'team' }], refusals: [] },
    hostFiles: files.map(manifestFile),
    entries: files.map(entryOf),
    platform: 'linux',
    namings: new Map(),
    projects: new Map([['app', '/w/src/app']]),
    places: new Map([['cli', PLACES]]),
    ...extra,
  };
}

function reasons(plan: HostImportPlan): string[] {
  return plan.refusals.map((refusal) => `${refusal.subject}: ${refusal.reason}`);
}

describe('planHostImport', () => {
  it("places a project's file and the person's file below the folders the host names here, tokens resolved", () => {
    const plan = planHostImport(input());
    assert.deepEqual(plan.refusals, []);
    const text = 'see /w/.teamrig/teams/a/rules.md';
    assert.deepEqual(plan.files, [
      {
        host: 'cli',
        kind: 'project-memory',
        project: 'app',
        projectFolder: '/w/src/app',
        folder: '/w/.cli/projects/app',
        path: 'notes/MEMORY.md',
        target: '/w/.cli/projects/app/notes/MEMORY.md',
        text,
        size: Buffer.byteLength(text),
        sha256: sha256Of(Buffer.from(text, 'utf8')),
      },
      {
        host: 'cli',
        kind: 'team-skill',
        project: undefined,
        projectFolder: undefined,
        folder: '/w/.cli/skills',
        path: 'a-ship/SKILL.md',
        target: '/w/.cli/skills/a-ship/SKILL.md',
        text: 'ship it',
        size: 7,
        sha256: sha256Of(Buffer.from('ship it', 'utf8')),
      },
    ]);
  });

  it('joins a target with the rules of the platform it lands on', () => {
    const places: HostPlaces = { kind: 'folders', folders: [{ kind: 'team-skill', project: undefined, folder: 'C:\\w\\.cli\\skills', namePrefixes: ['a-'] }] };
    const plan = planHostImport(input([SKILL], { platform: 'win32', places: new Map([['cli', places]]) }));
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.files[0]?.target, 'C:\\w\\.cli\\skills\\a-ship\\SKILL.md');
  });

  it('refuses a host this teamrig does not ship once, whatever number of its files the bundle holds', () => {
    const plan = planHostImport(input([MEMORY, SKILL], { places: new Map() }));
    assert.deepEqual(plan.files, []);
    assert.deepEqual(reasons(plan), ['hosts/cli: is not a host this teamrig ships; its files cannot go in on this machine']);
  });

  it('refuses a host that keeps nothing a move can write here, with the reason it gives', () => {
    const plan = planHostImport(input([MEMORY, SKILL], { places: new Map([['cli', { kind: 'none', reason: 'keeps no move files on linux' }]]) }));
    assert.deepEqual(reasons(plan), ['hosts/cli: keeps no move files on linux; its files cannot go in on this machine']);
  });

  it('refuses a file whose kind and project the host keeps no folder for here', () => {
    const places: HostPlaces = { kind: 'folders', folders: [] };
    const plan = planHostImport(input([MEMORY, SKILL], { places: new Map([['cli', places]]) }));
    assert.deepEqual(reasons(plan), [
      'hosts/cli/project-memory/app: cli keeps no project-memory folder for project app on this machine',
      'hosts/cli/team-skill/-: cli keeps no team-skill folder for the person on this machine',
    ]);
  });

  it("refuses a file outside the imported teams' own names", () => {
    const other: BundledHostFile = { ...SKILL, path: 'mine/SKILL.md' };
    const plan = planHostImport(input([other]));
    assert.deepEqual(plan.files, []);
    assert.deepEqual(reasons(plan), ["hosts/cli/team-skill/-/mine/SKILL.md: is no file of the imported teams' own team-skill names (a-)"]);
  });

  it('refuses the second of two files one file system reads as one target', () => {
    const upper: BundledHostFile = { ...SKILL, path: 'a-ship/skill.md' };
    const plan = planHostImport(input([SKILL, upper]));
    assert.equal(plan.files.length, 1);
    assert.deepEqual(reasons(plan), [
      'hosts/cli/team-skill/-/a-ship/skill.md: lands on /w/.cli/skills/a-ship/skill.md, where hosts/cli/team-skill/-/a-ship/SKILL.md lands too',
    ]);
  });

  it('refuses a file missing from the bundle folder, unreadable or changed after its export', () => {
    const missing = input([SKILL], { entries: [] });
    assert.deepEqual(reasons(planHostImport(missing)), ['hosts/cli/team-skill/-/a-ship/SKILL.md: is in the manifest but not in the bundle folder']);
    const unreadable = input([SKILL], { entries: [{ ...entryOf(SKILL), bytes: undefined }] });
    assert.deepEqual(reasons(planHostImport(unreadable)), ['hosts/cli/team-skill/-/a-ship/SKILL.md: could not be read']);
    const changed = input([SKILL], { entries: [{ ...entryOf(SKILL), bytes: Buffer.from('ship it now') }] });
    assert.deepEqual(reasons(planHostImport(changed)), [
      'hosts/cli/team-skill/-/a-ship/SKILL.md: differs from the size or sha256 the manifest records; the bundle was changed after its export',
    ]);
  });

  it('refuses a token with no path here once, naming the first file that holds it', () => {
    const second: BundledHostFile = { ...SKILL, text: 'see {{tr:team:z}}' };
    const first: BundledHostFile = { ...MEMORY, text: 'see {{tr:team:z}} and {{tr:team:a}}' };
    const plan = planHostImport(input([first, second]));
    assert.deepEqual(reasons(plan), [
      'token team:z: has no path on this machine (first in hosts/cli/project-memory/app/notes/MEMORY.md); give one with --map team:z=<path>',
    ]);
  });

  it("writes a host's folder name for this machine's path by the naming the host gives here", () => {
    const file: BundledHostFile = { ...SKILL, text: 'see {{tr:team:a|folder:cli}}-x' };
    const plan = planHostImport(input([file], { namings: new Map([['cli', (path: string) => path.replaceAll('/', '-')]]) }));
    assert.deepEqual(plan.refusals, []);
    assert.equal(plan.files[0]?.text, 'see -w-.teamrig-teams-a-x');
  });

  it('refuses the folder names of a host that names no folder here once, naming the first file', () => {
    const first: BundledHostFile = { ...MEMORY, text: '{{tr:team:a|folder:other}}' };
    const second: BundledHostFile = { ...SKILL, text: '{{tr:team:a|folder:other}}' };
    const plan = planHostImport(input([first, second]));
    assert.deepEqual(reasons(plan), [
      'folder names of other: are tokens this teamrig cannot write: other names no folder here (first in hosts/cli/project-memory/app/notes/MEMORY.md); update teamrig',
    ]);
  });

  it("leaves a token the teams' plan refused already to that refusal", () => {
    const file: BundledHostFile = { ...SKILL, text: 'see {{tr:team:z}}' };
    const refusals = [{ subject: 'token team:z', reason: 'has no path on this machine (first in teams/a/rules.md)' }];
    const plan = planHostImport(input([file], { plan: { tokens: [], refusals } }));
    assert.deepEqual(plan.refusals, []);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, posix, sep } from 'node:path';
import type { FileBytes } from '../core/file-bytes.ts';
import type { HostPaths } from '../ports/host/index.ts';
import { pathKey } from '../core/paths.ts';
import { MANIFEST } from '../permissions/trim.ts';
import { fieldPaths } from '../testing/field-paths.ts';
import { MemoryFiles, MemoryPathProbe } from '../testing/memory-files.ts';
import { textFileBytes } from '../testing/text-file-bytes.ts';
import { knownPlace, testPaths } from '../testing/host.ts';
import { BACKUP_FORMAT, manifestText, parseManifest, readManifest, type BackupManifest, type ParsedManifest, type SetupHostOf } from './backup-manifest.ts';
import { findSetupPlaces, sourceOfStored, teamSkillsOf, WALK_DEPTH, type SetupHost, type SetupLocations } from './backup-places.ts';
import { backupSetup, latestBackupOf, listBackups, sha256Of, storedPath, type SetupPorts } from './backup.ts';

const USER_HOME = join('/', 'u');
const CLAUDE = join(USER_HOME, '.claude');
const PROJECT = join('/', 'work', 'app');
/** Claude Code, the shipped host, whose paths keep its own folder at `<home>/.claude`. */
const HOST: SetupHost = { paths: testPaths(), userHome: USER_HOME, platform: process.platform };
const HOST_ID = 'claude-code';
const AT: SetupLocations = { host: HOST_ID, hostHome: CLAUDE, project: PROJECT, teamSkills: undefined };
/** A team whose `paths.skills` moves its skills into its own home. */
const TEAM_HOME = join('/', 'kit', 'teams', 'app');
const TEAM_SKILLS = join(TEAM_HOME, 'skills');
const TEAM_AT: SetupLocations = { ...AT, teamSkills: TEAM_SKILLS };
const MEMORY = knownPlace(HOST.paths.memoryFolder(USER_HOME, PROJECT));
const HOST_OF: SetupHostOf = (id) => (id === HOST_ID ? { kind: 'known', host: HOST } : { kind: 'unknown', why: `no AI CLI "${id}"` });

/**
 * Claude Code's setup places as Linux spells them, whichever platform the spec runs on: the shipped paths join with
 * the running platform's separator, which Linux's rules would read as part of a name.
 */
function linuxSpelledPaths(): HostPaths {
  const paths = testPaths({}, 'linux');
  const slashed = (path: string): string => path.split(sep).join(posix.sep);
  const agents = (userHome: string): string | undefined => {
    const folder = paths.userAgents(userHome);
    return folder === undefined ? undefined : slashed(folder);
  };
  const memory = (userHome: string, project: string): string | undefined => {
    const folder = paths.memoryFolder(userHome, project);
    return folder === undefined ? undefined : slashed(folder);
  };
  return {
    ...paths,
    home: (userHome) => slashed(paths.home(userHome)),
    userSettings: (userHome) => slashed(paths.userSettings(userHome)),
    folderSettings: (folder) => paths.folderSettings(folder).map((settings) => ({ ...settings, path: slashed(settings.path) })),
    userInstructions: (userHome) => slashed(paths.userInstructions(userHome)),
    folderInstructions: (folder) => paths.folderInstructions(folder).map(slashed),
    userRules: (userHome) => slashed(paths.userRules(userHome)),
    projectRules: (project) => slashed(paths.projectRules(project)),
    skills: (userHome) => slashed(paths.skills(userHome)),
    projectSkills: (project) => slashed(paths.projectSkills(project)),
    userAgents: agents,
    projectAgents: (project) => slashed(paths.projectAgents(project)),
    userSetupExtras: (userHome) => paths.userSetupExtras(userHome).map(slashed),
    projectSetupExtras: (project) => paths.projectSetupExtras(project).map(slashed),
    memoryFolder: memory,
  };
}

/** The manifest a parse read, or undefined for any other outcome. */
function manifestOf(parsed: ParsedManifest): BackupManifest | undefined {
  return parsed.kind === 'read' ? parsed.manifest : undefined;
}
const ROOT = join('/', 'state', 'teamrig', 'setup-backups');
const NOW = Date.parse('2030-01-08T10:00:00Z');

/** A user and project setup, with files beside it that are not setup. */
function seeded(extra: Readonly<Record<string, string>> = {}): MemoryFiles {
  return new MemoryFiles({
    [join(CLAUDE, 'CLAUDE.md')]: 'user rules',
    [join(CLAUDE, 'settings.json')]: '{}',
    [join(CLAUDE, 'skills', 'deploy', 'SKILL.md')]: 'deploy',
    [join(CLAUDE, 'skills', 'deploy', 'node_modules', 'x', 'index.js')]: 'a package',
    [join(CLAUDE, 'skills-parked', 'old', 'SKILL.md')]: 'parked',
    [join(CLAUDE, 'history.jsonl')]: 'not setup',
    [join(CLAUDE, 'projects', 'other', 'memory', 'MEMORY.md')]: 'another project',
    [join(PROJECT, 'CLAUDE.md')]: 'project rules',
    [join(PROJECT, '.claude', 'settings.local.json')]: '{}',
    [join(PROJECT, 'api', 'CLAUDE.md')]: 'api rules',
    [join(PROJECT, 'src', 'index.ts')]: 'code',
    [join('/', 'work', 'CLAUDE.md')]: 'parent rules',
    [join(MEMORY, 'MEMORY.md')]: '- index',
    [join(MEMORY, 'notes', 'a.md')]: 'a fact',
    ...extra,
  });
}

function portsOf(files: MemoryFiles, bytes: FileBytes = textFileBytes(files)): SetupPorts {
  return { files, probe: new MemoryPathProbe(files), bytes };
}

const STORED = [
  'files/user/CLAUDE.md',
  'files/user/settings.json',
  'files/user/skills/deploy/SKILL.md',
  'files/user/skills-parked/old/SKILL.md',
  'files/project/CLAUDE.md',
  'files/project/.claude/settings.local.json',
  'files/project/api/CLAUDE.md',
  'files/parents/1/CLAUDE.md',
  'files/memory/MEMORY.md',
  'files/memory/notes/a.md',
];

describe('findSetupPlaces', () => {
  it('finds the user, project, parent and memory files and nothing beside them', async () => {
    const files = seeded();
    const places = await findSetupPlaces(portsOf(files), HOST, AT);
    assert.deepEqual(places.files.map((file) => file.stored), STORED);
    assert.deepEqual(places.files.map((file) => file.kind), ['user', 'user', 'user', 'user', 'project', 'project', 'project', 'parents', 'memory', 'memory']);
    assert.deepEqual(places.skipped, [{ path: join(CLAUDE, 'skills', 'deploy', 'node_modules'), why: 'installed packages' }]);
    assert.ok(places.absent.includes(join(CLAUDE, 'settings.local.json')));
    assert.ok(places.absent.includes(join(PROJECT, '.claude', 'skills')));
  });

  it("names every place teamrig kept of Claude Code's setup before the places came from its paths, under the same stored paths", async () => {
    // The places as core named them itself, before T6969: a backup made since keeps each one where an older one did.
    const instructions = [['CLAUDE.md'], ['CLAUDE.local.md'], ['.claude', 'CLAUDE.md']];
    const user = [['CLAUDE.md'], ['settings.json'], ['settings.local.json'], ...['rules', 'skills', 'skills-parked', 'agents', 'commands', 'output-styles'].map((name) => [name, 'kept.md'])];
    const project = [...instructions, ['.claude', 'settings.json'], ['.claude', 'settings.local.json'], ...['rules', 'skills', 'skills-parked', 'agents', 'commands'].map((name) => ['.claude', name, 'kept.md'])];
    const seededFiles = Object.fromEntries([...user.map((parts) => join(CLAUDE, ...parts)), ...project.map((parts) => join(PROJECT, ...parts)), ...instructions.map((parts) => join('/', 'work', ...parts)), join(MEMORY, 'MEMORY.md')].map((path) => [path, 'x']));
    const places = await findSetupPlaces(portsOf(new MemoryFiles(seededFiles)), HOST, AT);
    const expected = [
      ...user.map((parts) => `files/user/${parts.join('/')}`),
      ...project.map((parts) => `files/project/${parts.join('/')}`),
      ...instructions.map((parts) => `files/parents/1/${parts.join('/')}`),
      'files/memory/MEMORY.md',
    ];
    assert.deepEqual(places.files.map((file) => file.stored).sort(), expected.sort());
  });

  it('keeps a file two kinds name once, for the first, when the project is the home folder', async () => {
    const files = new MemoryFiles({ [join(CLAUDE, 'settings.json')]: '{}', [join(CLAUDE, 'skills', 'a', 'SKILL.md')]: 'a' });
    const places = await findSetupPlaces(portsOf(files), HOST, { ...AT, project: USER_HOME });
    assert.deepEqual(places.files, [
      { kind: 'user', source: join(CLAUDE, 'settings.json'), stored: 'files/user/settings.json' },
      { kind: 'user', source: join(CLAUDE, 'skills', 'a', 'SKILL.md'), stored: 'files/user/skills/a/SKILL.md' },
    ]);
  });

  it("keeps the team's own skills folder and the parked skills beside it, and nothing else of the team's home", async () => {
    const files = seeded({
      [join(TEAM_SKILLS, 'review', 'SKILL.md')]: 'review',
      [join(TEAM_HOME, 'skills-parked', 'old-team', 'SKILL.md')]: 'parked',
      [join(TEAM_HOME, 'config.json')]: '{}',
      [join(TEAM_HOME, 'register', 'tasks.jsonl')]: 'not setup',
    });
    const places = await findSetupPlaces(portsOf(files), HOST, TEAM_AT);
    assert.deepEqual(
      places.files.filter((file) => file.kind === 'team-skills').map((file) => [file.source, file.stored]),
      [
        [join(TEAM_SKILLS, 'review', 'SKILL.md'), 'files/team-skills/skills/review/SKILL.md'],
        [join(TEAM_HOME, 'skills-parked', 'old-team', 'SKILL.md'), 'files/team-skills/skills-parked/old-team/SKILL.md'],
      ],
    );
    assert.deepEqual(places.files.filter((file) => file.kind !== 'team-skills').map((file) => file.stored), STORED);
  });

  it(`walks ${WALK_DEPTH} folders deep below a named folder and records the deeper one as skipped`, async () => {
    const levels = Array.from({ length: WALK_DEPTH + 1 }, (_, index) => `l${index + 1}`);
    const files = new MemoryFiles({
      [join(CLAUDE, 'skills', ...levels.slice(0, WALK_DEPTH), 'kept.md')]: 'kept',
      [join(CLAUDE, 'skills', ...levels, 'deep.md')]: 'deep',
    });
    const places = await findSetupPlaces(portsOf(files), HOST, AT);
    assert.deepEqual(places.files.map((file) => file.stored), [`files/user/skills/${levels.slice(0, WALK_DEPTH).join('/')}/kept.md`]);
    assert.deepEqual(places.skipped, [{ path: join(CLAUDE, 'skills', ...levels), why: `deeper than ${WALK_DEPTH} folders` }]);
  });
});

describe('teamSkillsOf', () => {
  it("names the team's skills folder only when it is not the AI CLI's own", () => {
    const own = HOST.paths.skills(USER_HOME);
    assert.equal(teamSkillsOf(undefined, own), undefined);
    assert.equal(teamSkillsOf(join(CLAUDE, 'skills'), own), undefined);
    assert.equal(teamSkillsOf(TEAM_SKILLS, own), TEAM_SKILLS);
  });
});

describe('sourceOfStored', () => {
  it('maps each stored path back to its file', async () => {
    const places = await findSetupPlaces(portsOf(seeded({ [join(TEAM_SKILLS, 'review', 'SKILL.md')]: 'review' })), HOST, TEAM_AT);
    assert.ok(places.files.some((file) => file.kind === 'team-skills'));
    for (const file of places.files) {
      assert.equal(pathKey(sourceOfStored(HOST, TEAM_AT, file.stored) ?? ''), pathKey(file.source), file.stored);
    }
  });

  it('refuses a path no backup makes, so a restore never writes outside the setup', () => {
    for (const stored of ['files/user/../../etc/passwd', 'files/user', 'files/user//x', 'files/user/a\\..\\..\\b', 'files/other/x', 'copies/user/x', 'files/parents/0/CLAUDE.md', 'files/parents/9/CLAUDE.md', 'files/parents/x/CLAUDE.md', 'files/parents/1', 'files/team-skills/skills/a/SKILL.md']) {
      assert.equal(sourceOfStored(HOST, AT, stored), undefined, stored);
    }
  });

  it('refuses a file beside the setup in a folder it keeps, as no place of its kind names it (T6969)', () => {
    // The user kind is kept below the AI CLI's own folder, which holds its history and sessions too; a project keeps
    // its code beside its instruction files; a parent folder keeps only its instruction files.
    for (const stored of ['files/user/history.jsonl', 'files/user/projects/other/memory/MEMORY.md', 'files/project/src/index.ts', 'files/project/.claude/todos.json', 'files/parents/1/notes.md']) {
      assert.equal(sourceOfStored(HOST, AT, stored), undefined, stored);
    }
    assert.equal(sourceOfStored(HOST, AT, 'files/project/api/v2/CLAUDE.md'), join(PROJECT, 'api', 'v2', 'CLAUDE.md'));
    assert.equal(sourceOfStored(HOST, AT, 'files/project/api/.claude/CLAUDE.md'), join(PROJECT, 'api', '.claude', 'CLAUDE.md'));
  });

  it('accepts a Windows place in any case and with either separator, and refuses one beside it (T6969)', () => {
    const paths = testPaths({}, 'win32');
    // A host that spells its project rules folder in another case and with forward slashes, as Windows finds it all the same.
    const host: SetupHost = { paths: { ...paths, projectRules: () => 'c:/WORK/app/.CLAUDE/Rules' }, userHome: 'D:\\Home', platform: 'win32' };
    const at: SetupLocations = { host: HOST_ID, hostHome: paths.home('D:\\Home'), project: 'C:\\Work\\App', teamSkills: undefined };
    assert.equal(sourceOfStored(host, at, 'files/project/.claude/rules/api.md'), 'C:\\Work\\App\\.claude\\rules\\api.md');
    assert.equal(sourceOfStored(host, at, 'files/user/SKILLS/deploy/SKILL.md'), 'D:\\Home\\.claude\\SKILLS\\deploy\\SKILL.md');
    assert.equal(sourceOfStored(host, at, 'files/project/.claude/todos.json'), undefined);
    // Linux tells the two spellings apart, so the same place in another case is not one it names.
    const linux: SetupHost = { paths: linuxSpelledPaths(), userHome: '/u', platform: 'linux' };
    const linuxAt: SetupLocations = { ...at, hostHome: '/u/.claude', project: '/work/app' };
    assert.equal(sourceOfStored(linux, linuxAt, 'files/user/skills/deploy/SKILL.md'), '/u/.claude/skills/deploy/SKILL.md');
    assert.equal(sourceOfStored(linux, linuxAt, 'files/user/SKILLS/deploy/SKILL.md'), undefined);
  });

  it("refuses a team-skills path outside the team's two skills folders", () => {
    for (const stored of ['files/team-skills/config.json', 'files/team-skills/register/tasks.jsonl', 'files/team-skills', 'files/team-skills/skills/../config.json', 'files/team-skills/..']) {
      assert.equal(sourceOfStored(HOST, TEAM_AT, stored), undefined, stored);
    }
  });
});

describe('backupSetup', () => {
  it('copies each setup file into the stamped folder and writes the manifest last', async () => {
    const files = seeded();
    const result = await backupSetup(portsOf(files), HOST, AT, ROOT, NOW);
    assert.equal(result.stamp, '20300108T100000Z');
    assert.equal(result.dir, join(ROOT, '20300108T100000Z'));
    assert.equal(files.get(storedPath(result.dir, 'files/user/skills/deploy/SKILL.md')), 'deploy');
    assert.equal(files.get(storedPath(result.dir, 'files/parents/1/CLAUDE.md')), 'parent rules');
    assert.deepEqual([...result.counts], [['user', 4], ['project', 3], ['parents', 1], ['memory', 2], ['team-skills', 0]]);
    const read = await readManifest(files, result.dir, HOST_OF);
    assert.equal(read.kind, 'read');
    const manifest = read.kind === 'read' ? read.manifest : undefined;
    assert.deepEqual(manifest, result.manifest);
    assert.equal(manifest?.createdAt, '2030-01-08T10:00:00.000Z');
    assert.deepEqual(manifest?.files.map((entry) => entry.stored), STORED);
    const deploy = manifest?.files.find((entry) => entry.stored === 'files/user/skills/deploy/SKILL.md');
    assert.deepEqual(deploy, { source: join(CLAUDE, 'skills', 'deploy', 'SKILL.md'), stored: 'files/user/skills/deploy/SKILL.md', bytes: 6, sha256: sha256Of(new TextEncoder().encode('deploy')) });
  });

  it('refuses a second backup in the same second and writes nothing more', async () => {
    const files = seeded();
    await backupSetup(portsOf(files), HOST, AT, ROOT, NOW);
    const before = await files.list(join(ROOT, '20300108T100000Z'));
    await assert.rejects(backupSetup(portsOf(files), HOST, AT, ROOT, NOW), /setup backup 20300108T100000Z already exists/);
    assert.deepEqual(await files.list(join(ROOT, '20300108T100000Z')), before);
  });

  it('counts a file gone between the walk and its copy as absent', async () => {
    const files = seeded();
    const gone = join(PROJECT, 'CLAUDE.md');
    const text = textFileBytes(files);
    const vanishing: FileBytes = { ...text, read: async (path) => (pathKey(path) === pathKey(gone) ? undefined : text.read(path)) };
    const result = await backupSetup(portsOf(files, vanishing), HOST, AT, ROOT, NOW);
    assert.equal(result.manifest.files.some((entry) => entry.source === gone), false);
    assert.ok(result.manifest.absent.includes(gone));
    assert.equal(result.counts.get('project'), 2);
  });
});

describe('parseManifest', () => {
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    createdAt: '2030-01-08T10:00:00.000Z',
    host: HOST_ID,
    hostHome: CLAUDE,
    project: PROJECT,
    teamSkills: TEAM_SKILLS,
    files: [
      { source: join(CLAUDE, 'CLAUDE.md'), stored: 'files/user/CLAUDE.md', bytes: 3, sha256: 'a'.repeat(64) },
      { source: join(TEAM_SKILLS, 'review', 'SKILL.md'), stored: 'files/team-skills/skills/review/SKILL.md', bytes: 6, sha256: 'b'.repeat(64) },
    ],
    absent: [join(CLAUDE, 'rules')],
    skipped: [{ path: join(CLAUDE, 'skills', 'node_modules'), why: 'installed packages' }],
  };
  const [entry, teamEntry] = manifest.files;
  /** The manifest as formats 1 and 2 wrote it: Claude Code's folder as `claudeDir`, no AI CLI named. */
  const { createdAt, project, teamSkills, files, absent, skipped } = manifest;
  const beforeHost = { createdAt, claudeDir: CLAUDE, project, teamSkills, files, absent, skipped };

  it('reads back the manifest it writes, with the AI CLI it names', () => {
    assert.deepEqual(parseManifest(manifestText(manifest), HOST_OF), { kind: 'read', manifest, host: HOST });
  });

  it('writes the fields of its format', () => {
    const written: Readonly<Record<number, readonly string[]>> = {
      3: ['absent[]', 'createdAt', 'files[].bytes', 'files[].sha256', 'files[].source', 'files[].stored', 'format', 'host', 'hostHome', 'project', 'skipped[].path', 'skipped[].why', 'teamSkills'],
    };
    assert.deepEqual(fieldPaths(JSON.parse(manifestText(manifest))), written[BACKUP_FORMAT]);
  });

  it("reads a format 2 manifest, made before the AI CLI was named, as one of Claude Code's setup in its claudeDir", () => {
    assert.deepEqual(manifestOf(parseManifest(JSON.stringify({ ...beforeHost, format: 2 }), HOST_OF)), manifest);
  });

  it('reads a format 1 manifest, made before the team skills folder, as one without it', () => {
    const files = manifest.files.slice(0, 1);
    const older = { format: 1, createdAt: manifest.createdAt, claudeDir: CLAUDE, project: PROJECT, files, absent: manifest.absent, skipped: manifest.skipped };
    assert.deepEqual(manifestOf(parseManifest(JSON.stringify(older), HOST_OF)), { ...manifest, teamSkills: undefined, files });
  });

  it('names the AI CLI of a manifest whose places this run cannot read, with why', () => {
    assert.deepEqual(parseManifest(manifestText({ ...manifest, host: 'other-cli' }), HOST_OF), { kind: 'host', host: 'other-cli', why: 'no AI CLI "other-cli"' });
  });

  it('refuses an edited or foreign manifest', () => {
    assert.ok(entry !== undefined && teamEntry !== undefined);
    const edited: readonly unknown[] = [
      { ...manifest, format: BACKUP_FORMAT + 1 },
      { ...manifest, format: 1 },
      { ...manifest, format: 2 },
      { ...beforeHost, format: BACKUP_FORMAT },
      { ...manifest, host: '' },
      { ...manifest, host: 7 },
      { ...manifest, hostHome: 'relative' },
      { ...manifest, teamSkills: 'relative' },
      { ...manifest, teamSkills: 7 },
      { ...manifest, teamSkills: undefined },
      { ...manifest, files: [{ ...teamEntry, stored: 'files/team-skills/config.json', source: join(TEAM_HOME, 'config.json') }] },
      { ...manifest, createdAt: 'yesterday' },
      { ...manifest, project: 'relative' },
      { ...manifest, files: [{ ...entry, source: join('/', 'etc', 'passwd') }] },
      { ...manifest, files: [{ ...entry, stored: 'files/user/../../etc/passwd' }] },
      { ...manifest, files: [{ ...entry, sha256: 'not a hash' }] },
      { ...manifest, files: [{ ...entry, bytes: -1 }] },
      { ...manifest, skipped: [{ path: 'x' }] },
      { ...manifest, absent: 'x' },
    ];
    for (const value of edited) {
      assert.deepEqual(parseManifest(JSON.stringify(value), HOST_OF), { kind: 'unreadable' }, JSON.stringify(value));
    }
    assert.deepEqual(parseManifest('{ not json', HOST_OF), { kind: 'unreadable' });
  });
});

describe('listBackups', () => {
  it('lists the stamped folders oldest first with their manifests, past other folders', async () => {
    const files = seeded({ [join(ROOT, 'notes', 'x.md')]: 'not a backup', [join(ROOT, '20290101T000000Z', MANIFEST)]: '{ broken' });
    const ports = portsOf(files);
    await backupSetup(ports, HOST, AT, ROOT, NOW);
    const listed = await listBackups(ports, ROOT, HOST_OF);
    assert.deepEqual(listed.map((backup) => [backup.stamp, backup.read.kind]), [['20290101T000000Z', 'unreadable'], ['20300108T100000Z', 'read']]);
    assert.deepEqual(await listBackups(ports, join('/', 'nowhere'), HOST_OF), []);
  });
});

describe('latestBackupOf', () => {
  it('finds the newest finished backup of the same setup, past unfinished ones and those of another setup', async () => {
    const files = seeded({ [join(TEAM_SKILLS, 'review', 'SKILL.md')]: 'review' });
    const ports = portsOf(files);
    await backupSetup(ports, HOST, TEAM_AT, ROOT, NOW);
    await backupSetup(ports, HOST, AT, ROOT, NOW + 1000);
    await backupSetup(ports, HOST, { ...TEAM_AT, project: join('/', 'work', 'other') }, ROOT, NOW + 2000);
    const newest = await backupSetup(ports, HOST, TEAM_AT, ROOT, NOW + 3000);
    await backupSetup(ports, HOST, { ...TEAM_AT, teamSkills: join('/', 'kit', 'teams', 'web', 'skills') }, ROOT, NOW + 4000);
    await files.write(join(ROOT, '20300108T100005Z', MANIFEST), '{ broken');
    await files.write(join(ROOT, '20300108T100006Z', 'files', 'user', 'CLAUDE.md'), 'a backup that did not finish');
    const listed = await listBackups(ports, ROOT, HOST_OF);
    assert.deepEqual(latestBackupOf(listed, TEAM_AT), { stamp: newest.stamp, madeAt: NOW + 3000 });
    assert.deepEqual(latestBackupOf(listed, AT), { stamp: '20300108T100001Z', madeAt: NOW + 1000 });
    assert.equal(latestBackupOf(listed, { ...AT, hostHome: join('/', 'v', '.claude') }), undefined);
    assert.equal(latestBackupOf(listed, { ...AT, host: 'antigravity-cli' }), undefined, "another AI CLI's setup");
    assert.equal(latestBackupOf([], AT), undefined);
  });
});

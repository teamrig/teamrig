import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { hostPaths } from '../adapters/hosts/antigravity-cli/paths.ts';
import { MemoryFiles, MemoryPathProbe } from '../testing/memory-files.ts';
import { textFileBytes } from '../testing/text-file-bytes.ts';
import { parseManifest, manifestText, type SetupHostOf } from './backup-manifest.ts';
import { findSetupPlaces, sourceOfStored, type SetupHost, type SetupLocations } from './backup-places.ts';
import { applyRestore, planRestore } from './backup-restore.ts';
import { backupSetup, type SetupPorts } from './backup.ts';

const USER_HOME = join('/', 'u');
const GEMINI = join(USER_HOME, '.gemini');
const PROJECT = join('/', 'work', 'app');
const ROOT = join('/', 'state', 'teamrig', 'setup-backups');
const NOW = Date.parse('2030-01-08T10:00:00Z');
/** Antigravity CLI, whose own folder `~/.gemini/config` holds its rules and skills but not its instruction file or settings. */
const AGY: SetupHost = { paths: hostPaths(process.platform), userHome: USER_HOME, platform: process.platform };
const AT: SetupLocations = { host: 'antigravity-cli', hostHome: AGY.paths.home(USER_HOME), project: PROJECT, teamSkills: undefined };
const SETTINGS = join(GEMINI, 'antigravity-cli', 'settings.json');

function portsOf(files: MemoryFiles): SetupPorts {
  return { files, probe: new MemoryPathProbe(files), bytes: textFileBytes(files) };
}

/** An Antigravity setup, with files beside it that are not its setup (its login, another AI CLI's instruction file). */
function seeded(): MemoryFiles {
  return new MemoryFiles({
    [join(GEMINI, 'GEMINI.md')]: 'user rules',
    [SETTINGS]: '{"model": "pro"}',
    [join(GEMINI, 'config', 'rules', 'style.md')]: 'style',
    [join(GEMINI, 'config', 'skills', 'deploy', 'SKILL.md')]: 'deploy',
    [join(GEMINI, 'oauth_creds.json')]: 'not setup',
    [join(PROJECT, 'AGENTS.md')]: 'project rules',
    [join(PROJECT, 'GEMINI.md')]: 'more project rules',
    [join(PROJECT, 'CLAUDE.md')]: "another AI CLI's",
    [join(PROJECT, '.agents', 'rules', 'api.md')]: 'api',
    [join(PROJECT, '.agents', 'skills', 'review', 'SKILL.md')]: 'review',
  });
}

describe('a setup backup of Antigravity CLI (T6969)', () => {
  it('keeps the places Antigravity reads, below the folder holding them all, and nothing of another AI CLI', async () => {
    const places = await findSetupPlaces(portsOf(seeded()), AGY, AT);
    assert.deepEqual(
      places.files.map((file) => file.stored),
      [
        'files/user/GEMINI.md',
        'files/user/antigravity-cli/settings.json',
        'files/user/config/rules/style.md',
        'files/user/config/skills/deploy/SKILL.md',
        'files/project/AGENTS.md',
        'files/project/GEMINI.md',
        'files/project/.agents/rules/api.md',
        'files/project/.agents/skills/review/SKILL.md',
      ],
    );
    assert.equal(places.files.some((file) => file.kind === 'memory'), false, 'Antigravity keeps no memory folder');
  });

  it('refuses a backup whose manifest names a file beside the setup in the folder it keeps, as its login', async () => {
    const backup = await backupSetup(portsOf(seeded()), AGY, AT, ROOT, NOW);
    assert.equal(sourceOfStored(AGY, AT, 'files/user/oauth_creds.json'), undefined);
    const login = { source: join(GEMINI, 'oauth_creds.json'), stored: 'files/user/oauth_creds.json', bytes: 9, sha256: '0'.repeat(64) };
    const edited = { ...backup.manifest, files: [...backup.manifest.files, login] };
    const hostOf: SetupHostOf = () => ({ kind: 'known', host: AGY });
    assert.deepEqual(parseManifest(manifestText(edited), hostOf), { kind: 'unreadable' });
  });

  it('restores an edited setting from its backup, reading the manifest through the AI CLI it names', async () => {
    const files = seeded();
    const ports = portsOf(files);
    const backup = await backupSetup(ports, AGY, AT, ROOT, NOW);
    assert.deepEqual([backup.manifest.host, backup.manifest.hostHome], ['antigravity-cli', join(GEMINI, 'config')]);
    const hostOf: SetupHostOf = (id) => (id === 'antigravity-cli' ? { kind: 'known', host: AGY } : { kind: 'unknown', why: 'not this one' });
    const read = parseManifest(manifestText(backup.manifest), hostOf);
    assert.equal(read.kind, 'read');
    await files.write(SETTINGS, '{"model": "flash"}');
    const plan = await planRestore(ports, AGY, backup.dir, backup.manifest);
    assert.deepEqual(plan.files.filter((file) => file.action === 'restore').map((file) => file.entry.source), [SETTINGS]);
    const outcomes = await applyRestore(ports, backup.dir, plan, false);
    assert.deepEqual(outcomes, [{ path: SETTINGS, step: 'restore', failed: undefined }]);
    assert.equal(files.get(SETTINGS), '{"model": "pro"}');
  });
});

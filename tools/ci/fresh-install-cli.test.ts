import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENT_MANIFEST, clientFileHash, clientManifestText } from '../../src/exec/client-integrity.ts';
import { TempRepo } from '../lib/temp-repo.ts';
import { PLUGIN_ROOT_VAR, POSIX_LAUNCHER } from './dist-smoke.ts';
import { GUARD_RUNNER } from './guard-limit.ts';

const CLI = fileURLToPath(new URL('./fresh-install-cli.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** The repo's own launchers, so the run starts the shims the plugin ships. */
const LAUNCHERS = [POSIX_LAUNCHER, `${POSIX_LAUNCHER}.cmd`];

/**
 * A stand-in for the built CLI: it takes its arguments as the real one does, rebuilt from the cmd shim's line, checks
 * it runs in the new team with the title whole, and prints what the real one prints for each step; `team` writes the
 * team's config file too, as a later step edits it. `fail` names a command it fails instead.
 */
function main(fail: string): string {
  return `import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CMD_SHIM_LINE_ENV, shimArgs } from ${JSON.stringify(new URL('../../src/cli/cmd-shim.ts', import.meta.url).href)};
const args = shimArgs(process.argv.slice(2), process.env[CMD_SHIM_LINE_ENV]) ?? [];
const said = {
  '--version': 'teamrig 1.2.3',
  team: 'ADDED T1 Set up the team, in progress, owner lead',
  start: 'START lead, Sat 11-14 16:50 IST',
  add: args.includes('Build the signup form') ? 'ADDED T2 open, p1, owner web, from lead | Build the signup form' : 'the title was cut',
  list: 'T2 open, Improvements, score 3.33, p1, owner web | Build the signup form',
  set: 'SET T2 in-progress, p1, owner web, from lead | Build the signup form',
  inbox: '- lead: T2 is yours (p1): Build the signup form',
  sessions: 'host: 6000 MB free; commit charge unknown',
  queue: args.slice(args.indexOf('--') + 1).join(' ') === 'git --version' ? 'DONE exit 0' : 'the step was cut',
};
if (args[0] === ${JSON.stringify(fail)} || process.env.TEAMRIG_TEAM !== 'demo') {
  console.error(args[0] + ' failed in team ' + process.env.TEAMRIG_TEAM);
  process.exitCode = 1;
} else {
  if (args[0] === 'team') {
    const folder = join(process.env.TEAMRIG_HOME, 'teams', 'demo');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'config.json'), '{}');
  }
  console.log(said[args[0]] ?? 'unknown command');
}
`;
}

/** A hook that reads its payload and exits 0, as each real one does on a fresh tab. */
const HOOK = `process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`;

/**
 * A hook that starts a hidden child from the clone and exits without waiting on it, as the real session start does
 * with its kit copy (T7060); the child holds on past the hook.
 */
const LINGERING_HOOK = `import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
spawn(process.execPath, [fileURLToPath(new URL('./linger.mjs', import.meta.url))], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`;

/**
 * The hidden child: it runs until the file `release` exists, so it is there however late a slow host lists it (T7956),
 * and ends by itself long after the run's own limit if no one writes that file.
 */
function linger(release: string): string {
  return `import { existsSync } from 'node:fs';
setInterval(() => existsSync(${JSON.stringify(release)}) && process.exit(0), 50);
setTimeout(() => process.exit(0), 600_000);
`;
}

/** A stand-in for the built guard runner's limit line. */
const GUARD_LIMIT = 'export const GUARD_LIMIT_MS = 12_000;\n';

const MANIFEST = JSON.stringify({
  hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node', args: [`${PLUGIN_ROOT_VAR}/hook.mjs`, 'hook', 'session-start'] }] }] },
});

describe('fresh-install-cli', () => {
  let repo: TempRepo;
  let release: string;
  beforeEach(() => {
    repo = new TempRepo('fresh-install').init();
    release = join(repo.outside, 'release');
  });
  afterEach(() => repo.remove());

  /**
   * Commits a plugin with the repo's launchers and one hook, as the clone takes it, and builds the stand-in CLI into
   * its dist, which main ignores (T4355).
   */
  function commitPlugin(fail: string, hook: string = HOOK): void {
    repo.write('.gitignore', 'plugins/teamrig/dist/\n');
    repo.write('plugins/teamrig/package.json', JSON.stringify({ type: 'module' }));
    repo.write('plugins/teamrig/hooks/hooks.json', MANIFEST);
    repo.write('plugins/teamrig/hook.mjs', hook);
    repo.write('plugins/teamrig/linger.mjs', linger(release));
    repo.write('plugins/teamrig/dist/cli/main.js', main(fail));
    repo.write(`plugins/teamrig/${GUARD_RUNNER}`, GUARD_LIMIT);
    repo.write(`plugins/teamrig/${CLIENT_MANIFEST}`, clientManifestText(new Map([[GUARD_RUNNER, clientFileHash(GUARD_LIMIT)]])));
    for (const launcher of LAUNCHERS) {
      repo.write(launcher, readFileSync(join(REPO_ROOT, ...launcher.split('/')), 'utf8'));
    }
    chmodSync(join(repo.dir, ...POSIX_LAUNCHER.split('/')), 0o755);
    repo.git('add', '-A');
    repo.git('update-index', '--chmod=+x', POSIX_LAUNCHER);
    repo.git('commit', '-q', '-m', 'plugin');
  }

  it('clones the committed tree, adds the built dist it does not track, runs every step from the PATH in a new team, then its hook', () => {
    commitPlugin('none');
    assert.equal(repo.git('ls-files', 'plugins/teamrig/dist').trim(), '');
    const result = repo.run(CLI);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^ {2}exit 0 git clone, no login$/m);
    assert.match(result.stdout, /^ {2}exit 0 copy in the built dist, as the release branch carries it$/m);
    assert.match(result.stdout, /^ {2}exit 0 inbox read$/m);
    assert.match(result.stdout, /^ {2}exit 0 sessions, the host memory the queue reads: host: 6000 MB free$/m);
    assert.match(result.stdout, /^ {2}exit 0 queue a first step$/m);
    assert.match(result.stdout, /^ {2}exit 0 SessionStart hook \(hook session-start\)$/m);
    assert.match(result.stdout, /^ {2}node os\.freemem\(\): \d+ MB free$/m);
    assert.match(result.stdout, new RegExp(`^fresh-install: a new team runs from a fresh clone on ${process.platform}\\n$`, 'm'));
  });

  it('waits for the hidden process a hook leaves running under the scratch home before it removes the home', async () => {
    commitPlugin('none', LINGERING_HOOK);
    const result = await repo.runLive(CLI, (stdout) => {
      if (/^ {2}waiting for 1 hidden process\(es\) under the scratch home$/m.test(stdout)) {
        writeFileSync(release, '');
      }
    });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^ {2}waited \d+ s for 1 hidden process\(es\) under the scratch home$/m);
  });

  it('names the step that failed and exits 1', () => {
    commitPlugin('list');
    const result = repo.run(CLI);
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^ {2}exit 1 list$/m);
    assert.match(result.stdout, new RegExp(`^fresh-install: 1 problem\\(s\\) on ${process.platform}:\\n {2}list: exit 1: list failed in team demo$`, 'm'));
  });

  it('exits 2 with the read error when the clone holds no hook manifest', () => {
    commitPlugin('none');
    repo.git('rm', '-q', 'plugins/teamrig/hooks/hooks.json');
    repo.git('commit', '-q', '-m', 'no hooks');
    const result = repo.run(CLI);
    assert.equal(result.status, 2, `${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /^fresh-install: ENOENT: .*hooks\.json/m);
  });
});

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { HOST_ADAPTERS } from '../../src/composition/adapters.ts';
import { nodeProgramRunner } from '../../src/core/program-runner.ts';
import { INSTALL_MARK_TIMEOUT_MS, nodeInstallMark } from '../../src/kit/install-mark.ts';
import { KIT_RELEASE_REPO } from '../../src/kit/kit-release.ts';
import { EXIT_CLEAN, EXIT_FINDINGS, EXIT_USAGE } from '../lib/exit.ts';
import { isRecord, stringField } from '../lib/guards.ts';
import { runMain } from '../lib/run-main.ts';
import { inheritedValue, removeScratchHome } from './fresh-install.ts';
import { gateEnv, gateRuns, pinnedReleases, restoreUserPath, runGate, type GateInput, type GateRelease, type GateRun, type UserPath } from './kit-gate.ts';
import { spawnRun } from './spawn-run.ts';

/** A clone, an install or a call: a kit install copies a whole release, which a slow runner's disk takes a while for. */
const STEP_TIMEOUT_MS = 300_000;

/** Reads or writes the user's own Path on Windows, unexpanded, as kit install's PATH step writes it. */
const USER_PATH_READ = "(Get-Item 'HKCU:\\Environment').GetValue('Path', $null, 'DoNotExpandEnvironmentNames')";
const USER_PATH_WRITE = "Set-ItemProperty -Path 'HKCU:\\Environment' -Name Path -Value $env:KIT_GATE_USER_PATH -Type ExpandString";

function powershell(command: string, env: Readonly<Record<string, string | undefined>>): string {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', env, windowsHide: true });
  if (result.status !== 0) throw new Error(`powershell failed (exit ${String(result.status)}): ${result.stderr.trim()}`);
  return result.stdout.replace(/\r?\n$/u, '');
}

/** The user's own Path in the registry, which only Windows keeps apart from the process's. */
const WINDOWS_USER_PATH: UserPath = {
  read: () => powershell(USER_PATH_READ, process.env),
  write: (value) => {
    powershell(USER_PATH_WRITE, { ...process.env, KIT_GATE_USER_PATH: value });
  },
};

/**
 * Runs the kit gate (kit-gate.ts) on this checkout's built release, against the older releases kit-gate.json pins,
 * each cloned at its tag from the release repository: the only network it uses is git's. Every home is a scratch
 * folder. kit install puts teamrig on the user's PATH as a session start does, which on Windows is the user's Path in
 * the registry even for a scratch home, so on Windows the Path is read first and written back last.
 */
async function main(): Promise<number> {
  const { values } = parseArgs({ options: { pins: { type: 'string', default: 'tools/ci/kit-gate.json' }, repo: { type: 'string', default: KIT_RELEASE_REPO } }, strict: true, allowPositionals: false });
  const pins = pinnedReleases(readFileSync(values.pins, 'utf8'));
  if (typeof pins === 'string') {
    console.log(`kit-gate: ${pins}`);
    return EXIT_USAGE;
  }
  const plugin = resolve('plugins/teamrig');
  const manifest: unknown = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
  const version = isRecord(manifest) ? stringField(manifest, 'version') : undefined;
  if (version === undefined) throw new Error('plugin.json names no version');
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const built: GateRelease = { version, commit: head, plugin };
  const userPath = process.platform === 'win32' ? WINDOWS_USER_PATH : undefined;
  const savedPath = userPath?.read();
  // The native realpath spells out Windows' short 8.3 names.
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'teamrig-kit-gate-'));
  const mark = nodeInstallMark(process.platform, nodeProgramRunner(INSTALL_MARK_TIMEOUT_MS), process.env['SystemRoot']);
  const findings: string[] = [];
  const from: GateRelease[] = [];
  let runs: readonly GateRun[] = [];
  try {
    for (const pin of pins) {
      const clone = join(root, `release-${pin.version}`);
      const cloned = spawnRun(
        { file: 'git', args: ['-c', 'advice.detachedHead=false', 'clone', '-q', '--depth', '1', '--branch', `v${pin.version}`, values.repo, clone], input: '' },
        { env: process.env, cwd: root, timeout: STEP_TIMEOUT_MS },
      );
      const at = spawnSync('git', ['-C', clone, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      if (cloned.status !== 0 || at !== pin.commit) {
        findings.push(`v${pin.version}: the clone ${cloned.status === 0 ? `is at ${at}, not the pinned ${pin.commit}` : `failed: ${cloned.stderr.trim()}`}`);
        continue;
      }
      from.push({ ...pin, plugin: join(clone, 'plugins', 'teamrig') });
    }
    const input: GateInput = { root, nodePath: process.execPath, built, from, hosts: Object.keys(HOST_ADAPTERS), path: inheritedValue(process.env, 'PATH', '') };
    runs = gateRuns(input);
    for (const each of runs) mkdirSync(each.home, { recursive: true });
    const report = runGate(runs, (request, cwd, home) => spawnRun(request, { env: gateEnv(input, home, process.env), cwd, timeout: STEP_TIMEOUT_MS }));
    report.log.forEach((line) => console.log(`  ${line}`));
    findings.push(...report.findings);
  } finally {
    // A kit install marks its copy read-only to the account (src/kit/install-mark.ts), which a plain removal cannot take.
    for (const each of runs) await removeScratchHome(each.home, mark, (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5 }));
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    if (restoreUserPath(savedPath, userPath)) console.log('  the user Path the kit installs changed is written back');
  }
  if (findings.length === 0) {
    console.log(`kit-gate: ${built.version} installs, upgrades from ${from.map((each) => each.version).join(', ')} and rolls back, through the kit launcher on ${process.platform}`);
    return EXIT_CLEAN;
  }
  console.log(`kit-gate: ${String(findings.length)} problem(s) on ${process.platform}:`);
  findings.forEach((finding) => console.log(`  ${finding}`));
  return EXIT_FINDINGS;
}

process.exitCode = await runMain('kit-gate', main, (line) => console.error(line));

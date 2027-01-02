import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadShippedHosts } from '../../src/composition/host-ports.ts';
import { nodeProgramRunner } from '../../src/core/program-runner.ts';
import { nodeInstallMark } from '../../src/kit/install-mark.ts';
import { KIT_RELEASE_REPO } from '../../src/kit/kit-release.ts';
import { hostBlockReplies } from '../build/block-replies.ts';
import { EXIT_CLEAN, EXIT_FINDINGS, EXIT_USAGE } from '../lib/exit.ts';
import { isRecord, stringField } from '../lib/guards.ts';
import { runMain } from '../lib/run-main.ts';
import { inheritedValue, removeScratchHome } from './fresh-install.ts';
import { gateEnv, gatePlan, gateRuns, installPlan, keepUserPath, passLine, pinnedReleases, powerShell, runGate, schemaHosts, type GateInput, type GateRelease, type GateRun } from './kit-gate.ts';
import { parseShard } from './shard.ts';
import { spawnRun } from './spawn-run.ts';

/** A clone, an install or a call: a kit install copies a whole release, which a slow runner's disk takes a while for. */
const STEP_TIMEOUT_MS = 300_000;

/** The AI CLIs a release's plugin folder ships, from its config schema, or why it names none. */
function releaseHosts(plugin: string): readonly string[] | string {
  try {
    return schemaHosts(readFileSync(join(plugin, 'config.schema.json'), 'utf8'));
  } catch {
    return 'its config.schema.json is missing or unreadable';
  }
}

/**
 * Runs the kit gate (kit-gate.ts) on this checkout's built release, against the older releases kit-gate.json pins,
 * each cloned at its tag from the release repository: the only network it uses is git's. Every home is a scratch
 * folder. kit install puts teamrig on the user's PATH as a session start does, which on Windows is the user's Path in
 * the registry even for a scratch home, so on Windows the Path is read first and written back last; so two gates never
 * run at once on one Windows machine. `--shard <i>/<n>` makes only that part of the runs, each shard on its own runner.
 * `--installs` makes the two whole `teamrig install` runs instead, on a GitHub-hosted runner alone; they also fetch the
 * pinned task UI.
 */
async function main(): Promise<number> {
  const { values } = parseArgs({ options: { pins: { type: 'string', default: 'tools/ci/kit-gate.json' }, repo: { type: 'string', default: KIT_RELEASE_REPO }, shard: { type: 'string' }, installs: { type: 'boolean', default: false } }, strict: true, allowPositionals: false });
  const pins = pinnedReleases(readFileSync(values.pins, 'utf8'));
  if (typeof pins === 'string') {
    console.log(`kit-gate: ${pins}`);
    return EXIT_USAGE;
  }
  const plugin = resolve('plugins/teamrig');
  const manifest: unknown = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
  const version = isRecord(manifest) ? stringField(manifest, 'version') : undefined;
  if (version === undefined) throw new Error('plugin.json names no version');
  const shard = parseShard(values.shard ?? '1/1');
  const plan = typeof shard === 'string' ? shard : values.installs ? installPlan(process.env, values.shard) : gatePlan(pins, version, shard);
  if (typeof plan === 'string') {
    console.log(`kit-gate: ${plan}`);
    return EXIT_USAGE;
  }
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const builtHosts = releaseHosts(plugin);
  if (typeof builtHosts === 'string') throw new Error(`the built release: ${builtHosts}`);
  const built: GateRelease = { version, commit: head, plugin, hosts: builtHosts };
  const replies = hostBlockReplies(await loadShippedHosts(nodeProgramRunner(STEP_TIMEOUT_MS)));
  const replyHosts = Object.keys(replies).filter((host) => replies[host]?.['PreToolUse'] !== undefined);
  const userPath = keepUserPath(process.platform, powerShell(spawnRun, process.cwd(), STEP_TIMEOUT_MS), process.env);
  // The native realpath spells out Windows' short 8.3 names.
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'teamrig-kit-gate-'));
  const mark = nodeInstallMark(process.platform, process.env['SystemRoot'], nodeProgramRunner);
  const findings: string[] = [];
  const from: GateRelease[] = [];
  let runs: readonly GateRun[] = [];
  try {
    for (const pin of plan.pins) {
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
      const clonePlugin = join(clone, 'plugins', 'teamrig');
      const hosts = releaseHosts(clonePlugin);
      if (typeof hosts === 'string') {
        findings.push(`v${pin.version}: ${hosts}`);
        continue;
      }
      from.push({ ...pin, plugin: clonePlugin, hosts });
    }
    const input: GateInput = { root, nodePath: process.execPath, built, fresh: plan.fresh, installs: plan.installs, from, replyHosts, path: inheritedValue(process.env, 'PATH', ''), platform: process.platform };
    runs = gateRuns(input);
    for (const each of runs) mkdirSync(each.home, { recursive: true });
    const report = runGate(runs, (request, cwd, home) => spawnRun(request, { env: gateEnv(input, home, process.env), cwd, timeout: STEP_TIMEOUT_MS }), {
      say: (line) => console.log(`  ${line}`),
      now: () => performance.now(),
    });
    findings.push(...report.findings);
  } finally {
    // A kit install marks its copy read-only to the account (src/kit/install-mark.ts), which a plain removal cannot take.
    for (const each of runs) await removeScratchHome(each.home, mark, (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5 }));
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    // A loop, not a callback: on a runner with no user Path to restore, a callback would be a function never called.
    for (const line of userPath.restore()) console.log(`  ${line}`);
  }
  if (findings.length === 0) {
    console.log(passLine(built.version, plan, process.platform));
    return EXIT_CLEAN;
  }
  console.log(`kit-gate: ${String(findings.length)} problem(s) on ${process.platform}:`);
  findings.forEach((finding) => console.log(`  ${finding}`));
  return EXIT_FINDINGS;
}

process.exitCode = await runMain('kit-gate', main, (line) => console.error(line));

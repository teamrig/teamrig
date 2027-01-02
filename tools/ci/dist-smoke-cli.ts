import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EXIT_CLEAN, EXIT_FINDINGS, EXIT_USAGE } from '../lib/exit.ts';
import { createGit } from '../lib/git.ts';
import { runMain } from '../lib/run-main.ts';
import { isRecord, stringField } from '../lib/guards.ts';
import { adapterFindings, builtAdapterSides } from './adapter-smoke.ts';
import { launcherModeFinding, smokeDist, type Runner } from './dist-smoke.ts';
import { hungGuardFinding, nodeCopyFiles, stretchGuardLimit } from './guard-limit.ts';
import { spawnRun } from './spawn-run.ts';
import { scaledLimitMs, withCheckTimeScale } from '../../src/core/time-limit.ts';
import { folderFault, nodeLauncherFiles } from '../../src/kit/launcher.ts';

const PLUGIN_ROOT = resolve('plugins', 'teamrig');

/** The limit on one run of the built plugin, as written; the check's time scale stretches it. */
const SPAWN_TIMEOUT_MS = 15_000;

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * Runs a scratch copy of the built plugin as an installed one, in team `smoke` with an empty kit home. The copy's guards
 * get a longer limit (guard-limit.ts), so a loaded host fails none of them.
 */
async function main(): Promise<number> {
  const plugin = readJson(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'));
  const version = isRecord(plugin) ? stringField(plugin, 'version') : undefined;
  if (version === undefined) {
    console.log('dist-smoke: plugin.json has no version');
    return EXIT_USAGE;
  }
  const scratch = mkdtempSync(join(tmpdir(), 'teamrig-smoke-'));
  try {
    const home = join(scratch, 'home');
    const copy = join(scratch, 'plugin');
    mkdirSync(home);
    cpSync(PLUGIN_ROOT, copy, { recursive: true });
    // The check's time scale stretches the smoke's own limit and the hooks' git children, not the guard runner's limit.
    const env = withCheckTimeScale({ ...process.env, TEAMRIG_HOME: home, TEAMRIG_TEAM: 'smoke' });
    const run: Runner = (request) => spawnRun(request, { env, cwd: home, timeout: scaledLimitMs(SPAWN_TIMEOUT_MS, env) });
    const limits = [hungGuardFinding(copy, process.execPath, run, nodeCopyFiles), stretchGuardLimit(copy, nodeCopyFiles)];
    const findings = smokeDist(
      {
        platform: process.platform,
        pluginRoot: copy,
        manifest: readJson(join(PLUGIN_ROOT, 'hooks', 'hooks.json')),
        version,
        nodePath: process.execPath,
        comspec: process.env['ComSpec'] ?? 'cmd.exe',
      },
      run,
    );
    findings.push(...limits.filter((finding) => finding !== undefined));
    const mode = await launcherModeFinding(createGit(process.cwd()));
    if (mode !== undefined) {
      findings.push(mode);
    }
    // An install copies this folder whole, and the kit launcher checks the copy before it runs a line of it.
    const fault = await folderFault(nodeLauncherFiles, PLUGIN_ROOT);
    if (fault !== undefined) {
      findings.push(`kit launcher: ${fault}; it would refuse every installed copy of this build`);
    }
    const adapters = await builtAdapterSides(PLUGIN_ROOT);
    findings.push(...('finding' in adapters ? [adapters.finding] : await adapterFindings(adapters.sides)));
    if (findings.length === 0) {
      console.log(`dist-smoke: the launcher, every hook and every adapter run from the dist on ${process.platform}`);
      return EXIT_CLEAN;
    }
    console.log(`dist-smoke: ${findings.length} problem(s) on ${process.platform}:`);
    findings.forEach((finding) => console.log(`  ${finding}`));
    return EXIT_FINDINGS;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

process.exitCode = await runMain('dist-smoke', main, (line) => console.error(line));

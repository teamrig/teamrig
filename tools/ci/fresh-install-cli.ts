import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { DIST_DIR } from '../build/dist-dir.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { runMain } from '../lib/run-main.ts';
import { nodeProgramRunner } from '../../src/core/program-runner.ts';
import { nodeInstallMark } from '../../src/kit/install-mark.ts';
import { nodeSessionProcesses } from '../../src/open/session-processes.ts';
import {
  awaitScratchProcesses,
  freshInstall,
  inheritedValue,
  installEnv,
  removeScratchHome,
  type InstallInput,
  type InstallRunner,
  type ScratchProcessPorts,
} from './fresh-install.ts';
import { nodeCopyFiles, stretchGuardLimit } from './guard-limit.ts';
import { spawnRun } from './spawn-run.ts';

/** This machine's processes, for the wait on what the run left running; an end sweeps the process's whole tree on Windows. */
function scratchPorts(): ScratchProcessPorts {
  const processes = nodeSessionProcesses();
  return {
    list: async () => (await processes.list())?.map((entry) => entry.info),
    end: (pid) => processes.end(pid, 'force'),
    sleep: (ms) => sleep(ms),
    now: () => Date.now(),
    found: (count) => console.log(`  waiting for ${count} hidden process(es) under the scratch home`),
  };
}

/**
 * A new developer's first run of the committed tree in this checkout, cloned over `file://` into an empty home with
 * the dist this checkout built (fresh-install.ts). Prints each step's exit, then what failed.
 */
async function main(): Promise<number> {
  // The native realpath spells out Windows' short 8.3 names, which cmd.exe would otherwise have to take as written.
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), 'teamrig-install-'));
  try {
    const input: InstallInput = {
      platform: process.platform,
      source: pathToFileURL(resolve('.')).href,
      dist: resolve(DIST_DIR),
      home,
      path: inheritedValue(process.env, 'PATH', ''),
      nodePath: process.execPath,
      comspec: inheritedValue(process.env, 'ComSpec', 'cmd.exe'),
    };
    const env = installEnv(input, process.env);
    const run: InstallRunner = (request, cwd) => spawnRun(request, { env, cwd, timeout: 120_000 });
    const report = freshInstall(
      input,
      run,
      (plugin) => JSON.parse(readFileSync(join(plugin, 'hooks', 'hooks.json'), 'utf8')),
      (plugin) => stretchGuardLimit(plugin, nodeCopyFiles),
    );
    // The check owns what its steps start: the session start's hidden kit copy outlives the hook (T7129).
    const waited = await awaitScratchProcesses(home, process.platform, scratchPorts());
    [...report.log, ...waited.log].forEach((line) => console.log(`  ${line}`));
    // Beside the sessions step's reading: on macOS Node counts free pages only, below what the queue reads (T2634).
    console.log(`  node os.freemem(): ${Math.round(freemem() / 1024 / 1024)} MB free`);
    const findings = [...report.findings, ...waited.findings];
    if (findings.length === 0) {
      console.log(`fresh-install: a new team runs from a fresh clone on ${process.platform}`);
      return EXIT_CLEAN;
    }
    console.log(`fresh-install: ${findings.length} problem(s) on ${process.platform}:`);
    findings.forEach((finding) => console.log(`  ${finding}`));
    return EXIT_FINDINGS;
  } finally {
    const mark = nodeInstallMark(process.platform, process.env['SystemRoot'], nodeProgramRunner);
    // The retries cover a scanner or indexer that opens a new file for a moment on Windows; the run's own processes were awaited above.
    await removeScratchHome(home, mark, (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5 }));
  }
}

process.exitCode = await runMain('fresh-install', main, (line) => console.error(line));

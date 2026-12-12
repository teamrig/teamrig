import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import type { Writable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { nodeTranscriptSource } from '../budget/discover.ts';
import { HOST_PROGRAM_TIMEOUT_MS, loadHostPorts, loadShippedHosts } from '../composition/host-ports.ts';
import { nodeTerminalPrograms } from '../composition/terminal-programs.ts';
import { resolveKitHome } from '../core/home.ts';
import { nodeFileBytes } from '../core/file-bytes.ts';
import { nodeFiles } from '../core/files.ts';
import { nodeFolderSignals } from '../core/folder-signals.ts';
import { GIT_TREES } from '../delivery/git-tree.ts';
import { nodeHostCpu } from '../delivery/cpu.ts';
import { nodeHostMemory } from '../delivery/memory.ts';
import { nodeProcessSharing, sharedHostMemory } from '../delivery/shared-processes.ts';
import { launchingShellsOf, nodeEvery, starterWatch } from '../delivery/starter-watch.ts';
import { nodeStepRunner } from '../delivery/steps.ts';
import { idleSleep, realSleep, systemClock } from '../core/lock.ts';
import { nodeCallbackListener } from '../core/loopback-callback.ts';
import { OPENER_MAX_BYTES, OPENER_TIMEOUT_MS } from '../core/sign-in.ts';
import { RELEASED_UI } from '../ui/pin.ts';
import { NODE_PATH_PROBE } from '../core/path-probe.ts';
import { NODE_FOLDER_LISTING } from '../core/folder-walk.ts';
import { storeWriters } from '../core/store-program.ts';
import { NODE_STORE_FOLDERS } from '../plugin-store/node-folders.ts';
import { nodeKitTree } from '../kit/kit-tree.ts';
import { INSTALL_MARK_TIMEOUT_MS, nodeInstallMark } from '../kit/install-mark.ts';
import { chatWebhook } from '../core/webhook.ts';
import { CREDENTIAL_TIMEOUT_MS, systemCredentialKeeper, systemCredentials } from '../core/credentials.ts';
import { nodeHttpClient } from '../core/http.ts';
import { nodeProgramRunner } from '../core/program-runner.ts';
import { nodeTerminal } from '../core/terminal.ts';
import { nodeHostTerminal } from '../overlay/node-terminal.ts';
import { installedPackagesSource } from '../overlay/installed.ts';
import { loadOverlayPackages } from '../overlay/packages.ts';
import { nodeFolderRunner } from '../overlay/folder-runner.ts';
import { GIT_CHECKOUT } from '../exec/binding.ts';
import { nodeExecSpawner } from '../exec/runner.ts';
import { processRuntimeProbe } from '../exec/runtime-pin.ts';
import { CONNECTOR_RUN_MAX_BYTES, CONNECTOR_RUN_TIMEOUT_MS } from '../plugin-api/index.ts';
import { GIT_PULLS } from '../sync/pull-conflicts.ts';
import { GIT_MERGE } from '../merge/git.ts';
import { nodeProcesses } from '../open/processes.ts';
import { nodeLoadedModules, systemOwnerProof } from '../owner-proof/system.ts';
import { nodeSessionProcesses } from '../open/session-processes.ts';
import { nodeStepHandoff } from '../open/step-handoff.ts';
import { httpPackageRegistry } from '../package-guard/registry.ts';
import { GIT_CLI, GIT_COMMIT_LOG } from '../push-guard/git.ts';
import { GIT_CHANGES } from '../changes/git.ts';
import { gitSecrets } from '../secret-guard/secrets-git.ts';
import { GIT_POINTER } from '../setup/pointer-git.ts';
import { requirementsCheck } from '../requirements/requirements.ts';
import { nodeHookRunner } from '../deploy/hooks.ts';
import { nodeShellRunner } from '../test-run/shell.ts';
import { NODE_WORKTREE_FILES } from '../worktree/files.ts';
import { GIT_WORKTREES } from '../worktree/git.ts';
import { stdioCountdownTerminal, terminalCountdown } from '../restore/countdown.ts';
import { LOGON_QUERY_TIMEOUT_MS, systemLogonEntry } from '../restore/logon.ts';
import { SHORTCUT_QUERY_TIMEOUT_MS, systemShortcutPlace } from '../restore/shortcut.ts';
import { SHUTDOWN_QUERY_TIMEOUT_MS, systemShutdownLog } from '../restore/shutdowns.ts';
import { processStopWatch } from '../restore/stops.ts';
import { nodeMarkExecutable } from '../restore/cli-on-path.ts';
import { USER_PATH_TIMEOUT_MS, systemUserPath } from '../restore/user-path.ts';
import { CMD_SHIM_LINE_ENV } from './cmd-shim.ts';
import { runningHostOf, sessionProcessCheckOf } from './host.ts';
import { runCli } from './run.ts';
import { signInPortsOf } from './sign-in-ports.ts';
import type { Output, ProcessExit } from './runtime.ts';

/** How an entry script runs the CLI. */
export interface NodeEntry {
  /** Where the run's lines go: the process's stdio (`main.ts`), or a buffer the guard runner judges (`guard-main.ts`). */
  readonly out: Output;
  /** The CLI's entry script, `main.js`, which `teamrig open`, the idle pass and the restart start again. */
  readonly script: string;
  /**
   * The run's whole stdin, such as a hook's JSON: the process's (`main.ts`), or the text the guard entry read and sent
   * its guard thread, which is given none: a thread with a stdin stream it never reads stays alive (T2433).
   */
  readonly readStdin: () => Promise<string>;
}

/** The process's own stdout and stderr, a line at a time; `stdoutClosed` is what `ignoreClosedPipe` gave for stdout. */
export function processOutput(stdoutClosed: AbortSignal): Output {
  return {
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
    closed: stdoutClosed,
  };
}

/**
 * Ends the stack dump a reader that closed early causes (`teamrig show T1 | head -2`): the write fails with EPIPE, and
 * with no 'error' listener node throws it as an uncaught exception. The run goes on to its own exit code, since a
 * command that also writes files must not stop halfway because nobody reads its output; any other stream error still
 * throws as before. The signal it returns aborts at that EPIPE, for the command that only prints and so has to end
 * with its reader (`Output.closed`).
 */
export function ignoreClosedPipe(stream: Writable): AbortSignal {
  const closed = new AbortController();
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
    closed.abort();
  });
  return closed.signal;
}

/**
 * The process adapter: real files, clock, git, child processes and stdio around the testable runner. Its own module,
 * apart from the entry scripts, so the guard runner can load it inside a try (T1818): one CLI module that fails to load
 * fails this import, not the entry.
 */
export async function runWithNode(argv: readonly string[], entry: NodeEntry): Promise<ProcessExit> {
  // The shim's command line is this run's alone: the steps, hooks and commands it starts take `process.env`, and a
  // teamrig among them that reads it would refuse its own arguments.
  const cmdShimLine = process.env[CMD_SHIM_LINE_ENV];
  delete process.env[CMD_SHIM_LINE_ENV];
  const sessionProcesses = nodeSessionProcesses();
  const hostPrograms = nodeProgramRunner(HOST_PROGRAM_TIMEOUT_MS);
  const host = await loadHostPorts(hostPrograms);
  const shippedHosts = await loadShippedHosts(hostPrograms);
  // The watch of this run's starters stops at the session that started it, which the hosts tell: built here, as the
  // watch is a part of the runtime the hosts are handed to.
  const isSessionProcess = sessionProcessCheckOf({ host, shippedHosts, env: process.env, platform: process.platform });
  return runCli(argv, {
    env: process.env,
    userHome: homedir(),
    cwd: process.cwd(),
    pid: process.pid,
    files: nodeFiles(realSleep),
    fileBytes: nodeFileBytes(realSleep),
    clock: systemClock,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    sleep: realSleep,
    idleSleep,
    releasedUi: RELEASED_UI,
    git: GIT_CLI,
    pointerGit: GIT_POINTER,
    commitLog: GIT_COMMIT_LOG,
    secretsGit: gitSecrets(process.env),
    out: entry.out,
    interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
    platform: process.platform,
    host,
    shippedHosts,
    processes: nodeProcesses(),
    stepHandoff: nodeStepHandoff(process.env),
    overlay: {
      packages: installedPackagesSource(nodeFiles(realSleep), resolveKitHome(process.env, homedir()), loadOverlayPackages),
      host: nodeHostTerminal(process.stdin, process.stdout),
      plain: nodeTerminal(process.stdin, process.stdout),
      runner: nodeFolderRunner(),
    },
    sessionProcesses,
    starters: starterWatch(sessionProcesses, { pid: process.pid, shells: launchingShellsOf(process.env, process.ppid) }, isSessionProcess, nodeEvery),
    folderSignals: nodeFolderSignals,
    signals: process,
    shell: nodeShellRunner(),
    steps: nodeStepRunner(process.platform),
    memory: sharedHostMemory(
      nodeHostMemory(process.platform),
      nodeProcessSharing(resolveKitHome(process.env, homedir()), sessionProcesses),
      nodeEvery,
    ),
    cpu: nodeHostCpu(),
    run: nodeProgramRunner(CONNECTOR_RUN_TIMEOUT_MS, CONNECTOR_RUN_MAX_BYTES),
    terminalPrograms: nodeTerminalPrograms(resolveKitHome(process.env, homedir()), process.pid),
    credentials: systemCredentials(process.platform, nodeProgramRunner(CREDENTIAL_TIMEOUT_MS)),
    keys: {
      keeper: systemCredentialKeeper(
        process.platform,
        nodeProgramRunner(CREDENTIAL_TIMEOUT_MS),
        storeWriters(() => ({ env: process.env, platform: process.platform, probe: NODE_PATH_PROBE, cwd: process.cwd() })),
      ),
      terminal: nodeTerminal(process.stdin, process.stdout),
    },
    http: nodeHttpClient(),
    probe: NODE_PATH_PROBE,
    folders: NODE_FOLDER_LISTING,
    pluginStore: NODE_STORE_FOLDERS,
    transcripts: nodeTranscriptSource,
    self: { node: process.execPath, script: entry.script, execArgv: process.execArgv },
    requirements: requirementsCheck({ env: process.env, platform: process.platform, probe: NODE_PATH_PROBE, nodeVersion: process.versions.node, gitVersion: async () => GIT_MERGE.gitVersion(process.cwd()), host: () => runningHostOf({ host, shippedHosts, env: process.env, platform: process.platform }) }),
    worktrees: { git: GIT_WORKTREES, files: NODE_WORKTREE_FILES },
    restore: {
      shutdowns: systemShutdownLog(process.platform, nodeProgramRunner(SHUTDOWN_QUERY_TIMEOUT_MS)),
      countdown: terminalCountdown(stdioCountdownTerminal(process.stdin, process.stdout)),
      stops: processStopWatch(process),
      logon: systemLogonEntry(process.platform, process.env['SystemRoot'], nodeProgramRunner(LOGON_QUERY_TIMEOUT_MS)),
      shortcuts: systemShortcutPlace(process.platform, nodeProgramRunner(SHORTCUT_QUERY_TIMEOUT_MS)),
      userPath: systemUserPath(process.platform, nodeProgramRunner(USER_PATH_TIMEOUT_MS), nodeFiles(realSleep), homedir()),
      markExecutable: nodeMarkExecutable(process.platform),
    },
    kitTree: nodeKitTree(),
    installMark: nodeInstallMark(process.platform, nodeProgramRunner(INSTALL_MARK_TIMEOUT_MS), process.env['SystemRoot']),
    mergeGit: GIT_MERGE,
    pulls: GIT_PULLS,
    changeGit: GIT_CHANGES,
    trees: GIT_TREES,
    hooks: nodeHookRunner(process.platform),
    packageRegistry: httpPackageRegistry(),
    exec: { spawner: nodeExecSpawner(process.platform), checkout: GIT_CHECKOUT, runtime: processRuntimeProbe(process.platform, process.execPath, process.version) },
    webhook: chatWebhook(),
    signIn: signInPortsOf({
      kitHome: resolveKitHome(process.env, homedir()),
      lock: { files: nodeFiles(realSleep), clock: systemClock, sleep: realSleep, pid: process.pid, sessionProcesses, newId: randomUUID },
      listen: nodeCallbackListener,
      opener: { platform: process.platform, env: process.env, probe: NODE_PATH_PROBE, run: nodeProgramRunner(OPENER_TIMEOUT_MS, OPENER_MAX_BYTES) },
    }),
    ownerProof: systemOwnerProof({ platform: process.platform, runner: nodeProgramRunner, loadedModules: nodeLoadedModules }),
    cmdShimLine,
    readStdin: entry.readStdin,
    newId: () => randomUUID(),
  });
}

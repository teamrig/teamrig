import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { nodeTranscriptSource } from '../budget/discover.ts';
import { nodeDeferredPorts, userIdOf } from '../composition/node-deferred-ports.ts';
import { HOST_PROGRAM_TIMEOUT_MS, loadHostPorts, loadShippedHosts } from '../composition/host-ports.ts';
import { resolveKitHome } from '../core/home.ts';
import { nodeFileBytes } from '../core/file-bytes.ts';
import { nodeFiles } from '../core/files.ts';
import { effectiveGitSettings, runGit } from '../core/git-run.ts';
import { nodeLineReader } from '../core/line-reader.ts';
import { nodeFolderSignals } from '../core/folder-signals.ts';
import { GIT_TREES } from '../delivery/git-tree.ts';
import { nodeHostCpu } from '../delivery/cpu.ts';
import { nodeHostMemory } from '../delivery/memory.ts';
import { NODE_PRIORITIES, raiseToNormal } from '../core/priority.ts';
import { nodeProcessSharing, sharedHostMemory } from '../delivery/shared-processes.ts';
import { launchingShellsOf, nodeEvery, starterWatch } from '../delivery/starter-watch.ts';
import { idleSleep, realSleep, systemClock } from '../core/lock.ts';
import { RELEASED_UI } from '../ui/pin.ts';
import { NODE_PATH_PROBE } from '../core/path-probe.ts';
import { NODE_FOLDER_LISTING } from '../core/folder-walk.ts';
import { processStoreWriters } from '../core/store-program.ts';
import { NODE_STORE_FOLDERS } from '../plugin-store/node-folders.ts';
import { nodeKitTree } from '../kit/kit-tree.ts';
import { nodeLauncherFiles } from '../kit/launcher.ts';
import { shippedChats } from '../composition/chat-ports.ts';
import { CREDENTIAL_TIMEOUT_MS, systemCredentialKeeper, systemCredentials } from '../core/credentials.ts';
import { nodeProgramRunner, type ProgramRunner } from '../core/program-runner.ts';
import { folderPrivacyOnUse, servePortsOnUse } from './on-use-ports.ts';
import { bothTerminals, nodeTerminal } from '../core/terminal.ts';
import { nodeHostTerminal } from '../overlay/node-terminal.ts';
import { nodeFolderRunner } from '../overlay/folder-runner.ts';
import { CONNECTOR_RUN_MAX_BYTES, CONNECTOR_RUN_TIMEOUT_MS } from '../plugin-api/index.ts';
import { GIT_PULLS } from '../sync/pull-conflicts.ts';
import { GIT_TASK_FILES } from '../overlap/task-files-git.ts';
import { GIT_MERGE, gitVersionIn } from '../merge/git.ts';
import { nodeProcesses } from '../open/processes.ts';
import { LOOKUP_TIMEOUT_MS, nodeSessionProcesses } from '../open/session-processes.ts';
import { nodeStepHandoff } from '../open/step-handoff.ts';
import { nodeTerminalModes } from '../open/terminal-reset.ts';
import { httpPackageRegistry } from '../package-guard/registry.ts';
import { GIT_CLI, GIT_COMMIT_LOG } from '../push-guard/git.ts';
import { GIT_CHANGES } from '../changes/git.ts';
import { gitSecrets } from '../secret-guard/secrets-git.ts';
import type { GitHooks } from '../git-hooks/hooks-place.ts';
import { GIT_POINTER } from '../setup/pointer-git.ts';
import { HEAD_FILE_CHECKOUT } from '../statusline/head-file.ts';
import { requirementsCheck } from '../requirements/requirements.ts';
import { nodeShellRunner } from '../test-run/shell.ts';
import { NODE_WORKTREE_FILES } from '../worktree/files.ts';
import { GIT_WORKTREES } from '../worktree/git.ts';
import { stdioCountdownTerminal, terminalCountdown } from '../restore/countdown.ts';
import { LOGON_QUERY_TIMEOUT_MS, systemLogonEntry } from '../restore/logon.ts';
import { SHORTCUT_QUERY_TIMEOUT_MS, systemShortcutPlace } from '../restore/shortcut.ts';
import { SHUTDOWN_QUERY_TIMEOUT_MS, systemShutdownLog } from '../restore/shutdowns.ts';
import { processStopWatch } from '../restore/stops.ts';
import { USER_PATH_TIMEOUT_MS, systemUserPath } from '../restore/user-path.ts';
import { CMD_SHIM_LINE_ENV } from './cmd-shim.ts';
import { runningHostOf, sessionProcessCheckOf } from './host.ts';
import { runCli } from './run.ts';
import type { CliRuntime, Output, ProcessExit } from './runtime.ts';

/**
 * The git hooks port, its module loaded by `load` at the first call and once: no guard reads it, and a guard thread
 * loads this file, so a guard's start pays nothing for it (T6807's ceiling on what that start loads).
 */
export function lazyGitHooks(load: () => Promise<GitHooks>): GitHooks {
  let loaded: Promise<GitHooks> | undefined;
  const hooks = (): Promise<GitHooks> => (loaded ??= load());
  return {
    place: async (dir) => (await hooks()).place(dir),
    mode: async (path) => (await hooks()).mode(path),
    setMode: async (path, mode) => (await hooks()).setMode(path, mode),
    isLink: async (path) => (await hooks()).isLink(path),
  };
}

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
  /** Told how long a guard may take to answer, once it has read the team's config; only the guard entry's runs set it (T7817). */
  readonly guardLimit?: (ms: number) => void;
}

/**
 * What one run takes from the process that asked for it, apart from the process that runs it: its environment, its
 * folder, and the process whose parents lead to the session (a hook's session is found by walking up from it). A run
 * from the command line takes its own process's ({@link ownProcessContext}); a resident teamrig answering a session's
 * hook (T7567) takes the request's, so two sessions' runs in one process never read each other's. What the running
 * process owns stays its own: its pid on locks and temporary files, its stdio, its signals.
 */
export interface NodeProcessContext {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  /** The process the run stands for: this one, or the client that sent a resident teamrig the hook. */
  readonly callerPid: number;
  /** That process's parent, where the walk up to the session starts. */
  readonly parentPid: number;
  /** The command line teamrig's cmd shim passed (cmd-shim.ts), the run's alone. */
  readonly cmdShimLine?: string;
  /** Whether the run may do an act that happens only once (`CliRuntime.mayActOnce`): always, in the caller's own process. */
  readonly mayActOnce: () => boolean;
  /** Whether the run may still write state a later event writes too (`CliRuntime.mayWriteState`): always, in the caller's own process. */
  readonly mayWriteState: () => boolean;
}

/**
 * This process's context; Own process on purpose: it is the one place a run reads them from `process`. The shim's
 * command line is this run's alone: it is taken out of `process.env`, which the
 * steps, hooks and commands it starts inherit, as a teamrig among them that read it would refuse its own arguments.
 */
export function ownProcessContext(): NodeProcessContext {
  const cmdShimLine = process.env[CMD_SHIM_LINE_ENV];
  delete process.env[CMD_SHIM_LINE_ENV];
  return {
    env: process.env,
    cwd: process.cwd(),
    callerPid: process.pid,
    parentPid: process.ppid,
    mayActOnce: () => true,
    mayWriteState: () => true,
    ...(cmdShimLine === undefined ? {} : { cmdShimLine }),
  };
}

/**
 * The process adapter: real files, clock, git, child processes and stdio around the testable runner. Its own module,
 * apart from the entry scripts, so the guard runner can load it inside a try (T1818): one CLI module that fails to load
 * fails this import, not the entry.
 *
 * Every guard hook builds this whole runtime, so a port only a few commands call (hooks, steps, exec, the owner's
 * proof, installs, release checks) loads its module at its first call, through composition/node-deferred-ports.ts
 * (T7036), and serve's and folder privacy's through on-use-ports.ts (T7171): a guard run never loads them.
 */
export async function runWithNode(argv: readonly string[], entry: NodeEntry, context: NodeProcessContext = ownProcessContext()): Promise<ProcessExit> {
  return runCli(argv, await nodeRuntimeOf(entry, context));
}

/** The runtime one run gets: the process's ports, with what the run takes from its caller read from `context`. */
export async function nodeRuntimeOf(entry: NodeEntry, context: NodeProcessContext): Promise<CliRuntime> {
  const { env, cwd, cmdShimLine } = context;
  // A program the run starts without its own environment or folder takes the run's, not the running process's.
  const runnerFor = (timeoutMs: number, maxBytes?: number): ProgramRunner => nodeProgramRunner(timeoutMs, maxBytes, { env, cwd });
  // Windows' key read starts PowerShell and compiles, which a queued step's below-normal priority starves on a busy host.
  const started = process.platform === 'win32' ? { started: (pid: number) => raiseToNormal(NODE_PRIORITIES, pid) } : {};
  const runCredentialTool = nodeProgramRunner(CREDENTIAL_TIMEOUT_MS, undefined, { env, cwd, ...started });
  const sessionProcesses = nodeSessionProcesses({ parentPid: context.parentPid, run: runnerFor(LOOKUP_TIMEOUT_MS) });
  const hostPrograms = runnerFor(HOST_PROGRAM_TIMEOUT_MS);
  const host = await loadHostPorts(hostPrograms);
  const shippedHosts = await loadShippedHosts(hostPrograms);
  // The watch of this run's starters stops at the session that started it, which the hosts tell: built here, as the
  // watch is a part of the runtime the hosts are handed to.
  const isSessionProcess = sessionProcessCheckOf({ host, shippedHosts, env, platform: process.platform });
  const deferred = nodeDeferredPorts({
    env,
    userHome: homedir(),
    platform: process.platform,
    pid: process.pid,
    execPath: process.execPath,
    version: process.version,
    uid: userIdOf(process),
  });
  return {
    env,
    userHome: homedir(),
    cwd,
    pid: process.pid,
    files: nodeFiles(realSleep),
    fileBytes: nodeFileBytes(realSleep),
    clock: systemClock,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    sleep: realSleep,
    idleSleep,
    every: nodeEvery,
    releasedUi: RELEASED_UI,
    git: GIT_CLI,
    checkout: HEAD_FILE_CHECKOUT,
    gitSettings: effectiveGitSettings,
    pointerGit: GIT_POINTER,
    commitLog: GIT_COMMIT_LOG,
    secretsGit: gitSecrets(env),
    gitHooks: lazyGitHooks(async () => (await import('../git-hooks/hooks-place.ts')).gitHooksOf(runGit)),
    out: entry.out,
    interactive: bothTerminals(process.stdin, process.stdout),
    platform: process.platform,
    host,
    shippedHosts,
    processes: nodeProcesses(),
    stepHandoff: nodeStepHandoff(env),
    terminalModes: nodeTerminalModes(process.stdout),
    overlay: {
      packages: deferred.overlayPackages,
      host: nodeHostTerminal(process.stdin, process.stdout),
      plain: nodeTerminal(process.stdin, process.stdout),
      runner: nodeFolderRunner(),
    },
    serve: servePortsOnUse({ files: nodeFiles(realSleep), sleep: realSleep, runnerFor, platform: process.platform }),
    sessionProcesses,
    starters: starterWatch(sessionProcesses, { pid: context.callerPid, shells: launchingShellsOf(env, context.parentPid) }, isSessionProcess, nodeEvery),
    folderSignals: nodeFolderSignals,
    signals: process,
    shell: nodeShellRunner(),
    steps: deferred.steps,
    memory: sharedHostMemory(
      nodeHostMemory(process.platform),
      nodeProcessSharing(resolveKitHome(env, homedir()), sessionProcesses),
      nodeEvery,
    ),
    cpu: nodeHostCpu(),
    run: runnerFor(CONNECTOR_RUN_TIMEOUT_MS, CONNECTOR_RUN_MAX_BYTES),
    terminalPrograms: deferred.terminalPrograms,
    terminalHosts: deferred.terminalHosts,
    credentials: systemCredentials(process.platform, runCredentialTool),
    keys: {
      keeper: systemCredentialKeeper(
        process.platform,
        runCredentialTool,
        processStoreWriters(process, NODE_PATH_PROBE),
      ),
      terminal: nodeTerminal(process.stdin, process.stdout),
    },
    http: deferred.http,
    releaseVerifier: deferred.releaseVerifier,
    releaseAttestations: deferred.releaseAttestations,
    probe: NODE_PATH_PROBE,
    folders: NODE_FOLDER_LISTING,
    pluginStore: NODE_STORE_FOLDERS,
    transcripts: nodeTranscriptSource,
    self: { node: process.execPath, script: entry.script, execArgv: process.execArgv },
    requirements: requirementsCheck({
      env,
      platform: process.platform,
      probe: NODE_PATH_PROBE,
      nodeVersion: process.versions.node,
      gitVersion: gitVersionIn(GIT_MERGE, { cwd: () => cwd }),
      host: () => runningHostOf({ host, shippedHosts, env, platform: process.platform }),
    }),
    worktrees: { git: GIT_WORKTREES, files: NODE_WORKTREE_FILES },
    restore: {
      shutdowns: systemShutdownLog(process.platform, runnerFor(SHUTDOWN_QUERY_TIMEOUT_MS)),
      countdown: terminalCountdown(stdioCountdownTerminal(process.stdin, process.stdout)),
      stops: processStopWatch(process),
      logon: systemLogonEntry(process.platform, env['SystemRoot'], runnerFor(LOGON_QUERY_TIMEOUT_MS)),
      shortcuts: systemShortcutPlace(process.platform, runnerFor(SHORTCUT_QUERY_TIMEOUT_MS)),
      userPath: systemUserPath(process.platform, runnerFor(USER_PATH_TIMEOUT_MS), nodeFiles(realSleep), homedir()),
      markExecutable: deferred.markExecutable,
    },
    kitTree: nodeKitTree(),
    installMark: deferred.installMark,
    privateFolder: deferred.privateFolder,
    launcherFiles: nodeLauncherFiles,
    folderPrivacy: folderPrivacyOnUse({
      platform: process.platform,
      files: nodeFiles(realSleep),
      runnerFor,
      systemRoot: env['SystemRoot'],
    }),
    mergeGit: GIT_MERGE,
    pulls: GIT_PULLS,
    changeGit: GIT_CHANGES,
    taskFiles: GIT_TASK_FILES,
    trees: GIT_TREES,
    hooks: deferred.hooks,
    packageRegistry: httpPackageRegistry(),
    exec: deferred.exec,
    webhook: deferred.webhook,
    chats: shippedChats(),
    ownerProof: deferred.ownerProof,
    cmdShimLine,
    guardLimit: entry.guardLimit,
    mayActOnce: context.mayActOnce,
    mayWriteState: context.mayWriteState,
    readStdin: entry.readStdin,
    readLine: nodeLineReader(process.stdin),
    newId: randomUUID,
  };
}

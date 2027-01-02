import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { nodeTranscriptSource } from "../budget/discover.js";
import { nodeDeferredPorts, userIdOf } from "../composition/node-deferred-ports.js";
import { HOST_PROGRAM_TIMEOUT_MS, loadHostPorts, loadShippedHosts } from "../composition/host-ports.js";
import { resolveKitHome } from "../core/home.js";
import { nodeFileBytes } from "../core/file-bytes.js";
import { nodeFiles } from "../core/files.js";
import { effectiveGitSettings, runGit } from "../core/git-run.js";
import { nodeLineReader } from "../core/line-reader.js";
import { nodeFolderSignals } from "../core/folder-signals.js";
import { GIT_TREES } from "../delivery/git-tree.js";
import { nodeHostCpu } from "../delivery/cpu.js";
import { nodeHostMemory } from "../delivery/memory.js";
import { NODE_PRIORITIES, raiseToNormal } from "../core/priority.js";
import { nodeProcessSharing, sharedHostMemory } from "../delivery/shared-processes.js";
import { launchingShellsOf, nodeEvery, starterWatch } from "../delivery/starter-watch.js";
import { idleSleep, realSleep, systemClock } from "../core/lock.js";
import { RELEASED_UI } from "../ui/pin.js";
import { NODE_PATH_PROBE } from "../core/path-probe.js";
import { NODE_FOLDER_LISTING } from "../core/folder-walk.js";
import { processStoreWriters } from "../core/store-program.js";
import { NODE_STORE_FOLDERS } from "../plugin-store/node-folders.js";
import { nodeKitTree } from "../kit/kit-tree.js";
import { nodeLauncherFiles } from "../kit/launcher.js";
import { shippedChats } from "../composition/chat-ports.js";
import { CREDENTIAL_TIMEOUT_MS, systemCredentialKeeper, systemCredentials } from "../core/credentials.js";
import { nodeProgramRunner } from "../core/program-runner.js";
import { folderPrivacyOnUse, servePortsOnUse } from "./on-use-ports.js";
import { bothTerminals, nodeTerminal } from "../core/terminal.js";
import { nodeHostTerminal } from "../overlay/node-terminal.js";
import { nodeFolderRunner } from "../overlay/folder-runner.js";
import { CONNECTOR_RUN_MAX_BYTES, CONNECTOR_RUN_TIMEOUT_MS } from "../plugin-api/index.js";
import { GIT_PULLS } from "../sync/pull-conflicts.js";
import { GIT_TASK_FILES } from "../overlap/task-files-git.js";
import { GIT_MERGE, gitVersionIn } from "../merge/git.js";
import { nodeProcesses } from "../open/processes.js";
import { LOOKUP_TIMEOUT_MS, nodeSessionProcesses } from "../open/session-processes.js";
import { nodeStepHandoff } from "../open/step-handoff.js";
import { nodeTerminalModes } from "../open/terminal-reset.js";
import { httpPackageRegistry } from "../package-guard/registry.js";
import { GIT_CLI, GIT_COMMIT_LOG } from "../push-guard/git.js";
import { GIT_CHANGES } from "../changes/git.js";
import { gitSecrets } from "../secret-guard/secrets-git.js";
import { GIT_POINTER } from "../setup/pointer-git.js";
import { HEAD_FILE_CHECKOUT } from "../statusline/head-file.js";
import { requirementsCheck } from "../requirements/requirements.js";
import { nodeShellRunner } from "../test-run/shell.js";
import { NODE_WORKTREE_FILES } from "../worktree/files.js";
import { GIT_WORKTREES } from "../worktree/git.js";
import { stdioCountdownTerminal, terminalCountdown } from "../restore/countdown.js";
import { LOGON_QUERY_TIMEOUT_MS, systemLogonEntry } from "../restore/logon.js";
import { SHORTCUT_QUERY_TIMEOUT_MS, systemShortcutPlace } from "../restore/shortcut.js";
import { SHUTDOWN_QUERY_TIMEOUT_MS, systemShutdownLog } from "../restore/shutdowns.js";
import { processStopWatch } from "../restore/stops.js";
import { USER_PATH_TIMEOUT_MS, systemUserPath } from "../restore/user-path.js";
import { CMD_SHIM_LINE_ENV } from "./cmd-shim.js";
import { runningHostOf, sessionProcessCheckOf } from "./host.js";
import { runCli } from "./run.js";
/**
 * The git hooks port, its module loaded by `load` at the first call and once: no guard reads it, and a guard thread
 * loads this file, so a guard's start pays nothing for it (T6807's ceiling on what that start loads).
 */
export function lazyGitHooks(load) {
    let loaded;
    const hooks = () => (loaded ??= load());
    return {
        place: async (dir) => (await hooks()).place(dir),
        mode: async (path) => (await hooks()).mode(path),
        setMode: async (path, mode) => (await hooks()).setMode(path, mode),
        isLink: async (path) => (await hooks()).isLink(path),
    };
}
/**
 * This process's context; Own process on purpose: it is the one place a run reads them from `process`. The shim's
 * command line is this run's alone: it is taken out of `process.env`, which the
 * steps, hooks and commands it starts inherit, as a teamrig among them that read it would refuse its own arguments.
 */
export function ownProcessContext() {
    const cmdShimLine = process.env[CMD_SHIM_LINE_ENV];
    delete process.env[CMD_SHIM_LINE_ENV];
    return {
        env: process.env,
        cwd: process.cwd(),
        callerPid: process.pid,
        parentPid: process.ppid,
        mayActOnce: () => true,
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
export async function runWithNode(argv, entry, context = ownProcessContext()) {
    return runCli(argv, await nodeRuntimeOf(entry, context));
}
/** The runtime one run gets: the process's ports, with what the run takes from its caller read from `context`. */
export async function nodeRuntimeOf(entry, context) {
    const { env, cwd, cmdShimLine } = context;
    // A program the run starts without its own environment or folder takes the run's, not the running process's.
    const runnerFor = (timeoutMs, maxBytes) => nodeProgramRunner(timeoutMs, maxBytes, { env, cwd });
    // Windows' key read starts PowerShell and compiles, which a queued step's below-normal priority starves on a busy host.
    const started = process.platform === 'win32' ? { started: (pid) => raiseToNormal(NODE_PRIORITIES, pid) } : {};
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
        gitHooks: lazyGitHooks(async () => (await import("../git-hooks/hooks-place.js")).gitHooksOf(runGit)),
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
        memory: sharedHostMemory(nodeHostMemory(process.platform), nodeProcessSharing(resolveKitHome(env, homedir()), sessionProcesses), nodeEvery),
        cpu: nodeHostCpu(),
        run: runnerFor(CONNECTOR_RUN_TIMEOUT_MS, CONNECTOR_RUN_MAX_BYTES),
        terminalPrograms: deferred.terminalPrograms,
        terminalHosts: deferred.terminalHosts,
        credentials: systemCredentials(process.platform, runCredentialTool),
        keys: {
            keeper: systemCredentialKeeper(process.platform, runCredentialTool, processStoreWriters(process, NODE_PATH_PROBE)),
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
        readStdin: entry.readStdin,
        readLine: nodeLineReader(process.stdin),
        newId: randomUUID,
    };
}

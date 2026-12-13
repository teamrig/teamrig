import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { text } from 'node:stream/consumers';
import { nodeTranscriptSource } from "../budget/discover.js";
import { HOST_PROGRAM_TIMEOUT_MS, loadHostPorts, loadShippedHosts } from "../composition/host-ports.js";
import { nodeTerminalPrograms } from "../composition/terminal-programs.js";
import { resolveKitHome } from "../core/home.js";
import { nodeFileBytes } from "../core/file-bytes.js";
import { nodeFiles } from "../core/files.js";
import { nodeLineReader } from "../core/line-reader.js";
import { nodeFolderSignals } from "../core/folder-signals.js";
import { GIT_TREES } from "../delivery/git-tree.js";
import { nodeHostCpu } from "../delivery/cpu.js";
import { nodeHostMemory } from "../delivery/memory.js";
import { nodeProcessSharing, sharedHostMemory } from "../delivery/shared-processes.js";
import { launchingShellsOf, nodeEvery, starterWatch } from "../delivery/starter-watch.js";
import { nodeStepRunner } from "../delivery/steps.js";
import { idleSleep, realSleep, systemClock } from "../core/lock.js";
import { RELEASED_UI } from "../ui/pin.js";
import { NODE_PATH_PROBE } from "../core/path-probe.js";
import { NODE_FOLDER_LISTING } from "../core/folder-walk.js";
import { storeWriters } from "../core/store-program.js";
import { NODE_STORE_FOLDERS } from "../plugin-store/node-folders.js";
import { nodeKitTree } from "../kit/kit-tree.js";
import { INSTALL_MARK_TIMEOUT_MS, nodeInstallMark } from "../kit/install-mark.js";
import { chatWebhook } from "../core/webhook.js";
import { CREDENTIAL_TIMEOUT_MS, systemCredentialKeeper, systemCredentials } from "../core/credentials.js";
import { nodeHttpClient } from "../core/http.js";
import { sigstoreVerifier } from "../kit/kit-attestation.js";
import { kitReleaseAttestations } from "../composition/release-attestations.js";
import { nodeProgramRunner } from "../core/program-runner.js";
import { nodeTerminal } from "../core/terminal.js";
import { nodeHostTerminal } from "../overlay/node-terminal.js";
import { installedPackagesSource } from "../overlay/installed.js";
import { loadOverlayPackages } from "../overlay/packages.js";
import { nodeFolderRunner } from "../overlay/folder-runner.js";
import { GIT_CHECKOUT } from "../exec/binding.js";
import { nodeExecSpawner } from "../exec/runner.js";
import { processRuntimeProbe } from "../exec/runtime-pin.js";
import { CONNECTOR_RUN_MAX_BYTES, CONNECTOR_RUN_TIMEOUT_MS } from "../plugin-api/index.js";
import { GIT_PULLS } from "../sync/pull-conflicts.js";
import { GIT_MERGE } from "../merge/git.js";
import { nodeProcesses } from "../open/processes.js";
import { nodeLoadedModules, systemOwnerProof } from "../owner-proof/system.js";
import { nodeSessionProcesses } from "../open/session-processes.js";
import { nodeStepHandoff } from "../open/step-handoff.js";
import { httpPackageRegistry } from "../package-guard/registry.js";
import { GIT_CLI, GIT_COMMIT_LOG } from "../push-guard/git.js";
import { GIT_CHANGES } from "../changes/git.js";
import { gitSecrets } from "../secret-guard/secrets-git.js";
import { GIT_POINTER } from "../setup/pointer-git.js";
import { requirementsCheck } from "../requirements/requirements.js";
import { nodeHookRunner } from "../deploy/hooks.js";
import { nodeShellRunner } from "../test-run/shell.js";
import { NODE_WORKTREE_FILES } from "../worktree/files.js";
import { GIT_WORKTREES } from "../worktree/git.js";
import { stdioCountdownTerminal, terminalCountdown } from "../restore/countdown.js";
import { LOGON_QUERY_TIMEOUT_MS, systemLogonEntry } from "../restore/logon.js";
import { SHORTCUT_QUERY_TIMEOUT_MS, systemShortcutPlace } from "../restore/shortcut.js";
import { SHUTDOWN_QUERY_TIMEOUT_MS, systemShutdownLog } from "../restore/shutdowns.js";
import { processStopWatch } from "../restore/stops.js";
import { nodeMarkExecutable } from "../restore/cli-on-path.js";
import { USER_PATH_TIMEOUT_MS, systemUserPath } from "../restore/user-path.js";
import { CMD_SHIM_LINE_ENV } from "./cmd-shim.js";
import { runningHostOf, sessionProcessCheckOf } from "./host.js";
import { runCli } from "./run.js";
/** The process's own stdout and stderr, a line at a time; `stdoutClosed` is what `ignoreClosedPipe` gave for stdout. */
export function processOutput(stdoutClosed) {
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
export function ignoreClosedPipe(stream) {
    const closed = new AbortController();
    stream.on('error', (error) => {
        if (error.code !== 'EPIPE')
            throw error;
        closed.abort();
    });
    return closed.signal;
}
/**
 * The process adapter: real files, clock, git, child processes and stdio around the testable runner. Its own module,
 * apart from the entry scripts, so the guard runner can load it inside a try (T1818): one CLI module that fails to load
 * fails this import, not the entry.
 */
export async function runWithNode(argv, entry) {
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
        memory: sharedHostMemory(nodeHostMemory(process.platform), nodeProcessSharing(resolveKitHome(process.env, homedir()), sessionProcesses), nodeEvery),
        cpu: nodeHostCpu(),
        run: nodeProgramRunner(CONNECTOR_RUN_TIMEOUT_MS, CONNECTOR_RUN_MAX_BYTES),
        terminalPrograms: nodeTerminalPrograms(resolveKitHome(process.env, homedir()), process.pid),
        credentials: systemCredentials(process.platform, nodeProgramRunner(CREDENTIAL_TIMEOUT_MS)),
        keys: {
            keeper: systemCredentialKeeper(process.platform, nodeProgramRunner(CREDENTIAL_TIMEOUT_MS), storeWriters(() => ({ env: process.env, platform: process.platform, probe: NODE_PATH_PROBE, cwd: process.cwd() }))),
            terminal: nodeTerminal(process.stdin, process.stdout),
        },
        http: nodeHttpClient(),
        releaseVerifier: sigstoreVerifier(),
        releaseAttestations: kitReleaseAttestations(nodeHttpClient()),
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
        ownerProof: systemOwnerProof({ platform: process.platform, runner: nodeProgramRunner, loadedModules: nodeLoadedModules }),
        cmdShimLine,
        readStdin: entry.readStdin,
        readLine: nodeLineReader(process.stdin),
        newId: () => randomUUID(),
    });
}

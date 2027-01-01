import { nodeFileBytes } from "../core/file-bytes.js";
import { nodeFiles } from "../core/files.js";
import { resolveKitHome } from "../core/home.js";
import { realSleep } from "../core/lock.js";
import { nodeProgramRunner } from "../core/program-runner.js";
import { deferredChatWebhook, deferredCheckoutProbe, deferredExecSpawner, deferredFunction, deferredHookRunner, deferredHttpClient, deferredInstallMark, deferredOwnerProof, deferredPrivateFolder, deferredReleaseAttestations, deferredRuntimeProbe, deferredStepRunner, deferredTerminalHosts, deferredTerminalPrograms, } from "./deferred-ports.js";
/** The user's POSIX id from a process, undefined where the platform gives none (Windows). */
export function userIdOf(proc) {
    return proc.getuid?.();
}
export async function loadOverlayPackages(facts) {
    const [{ installedPackagesSource }, { loadOverlayPackages: loadPackages }] = await Promise.all([import("../overlay/installed.js"), import("../overlay/packages.js")]);
    return installedPackagesSource(nodeFiles(realSleep), resolveKitHome(facts.env, facts.userHome), loadPackages);
}
export async function loadStepRunner(facts) {
    return (await import("../delivery/steps.js")).nodeStepRunner(facts.platform);
}
export async function loadTerminalPrograms(facts) {
    return (await import("./terminal-programs.js")).nodeTerminalPrograms(resolveKitHome(facts.env, facts.userHome), facts.pid);
}
/** The owner's terminal host pins, read through files that wait out a busy lock: only `owner pin` and the host check use them. */
export async function loadTerminalHosts(facts) {
    return (await import("./terminal-host-repin.js")).nodeTerminalHosts(facts.env, facts.pid, nodeFileBytes(realSleep));
}
export async function loadHttpClient() {
    return (await import("../core/http.js")).nodeHttpClient();
}
export async function loadReleaseVerifier() {
    return (await import("../kit/kit-attestation.js")).sigstoreVerifier();
}
export async function loadReleaseAttestations() {
    const [{ kitReleaseAttestations }, { nodeHttpClient }] = await Promise.all([import("./release-attestations.js"), import("../core/http.js")]);
    return kitReleaseAttestations(nodeHttpClient());
}
export async function loadMarkExecutable(facts) {
    return (await import("../restore/cli-on-path.js")).nodeMarkExecutable(facts.platform);
}
export async function loadInstallMark(facts) {
    const { nodeInstallMark } = await import("../kit/install-mark.js");
    return nodeInstallMark(facts.platform, facts.env['SystemRoot'], nodeProgramRunner);
}
export async function loadPrivateFolder(facts) {
    return (await import("../core/private-folder.js")).nodePrivateFolder(facts.platform, facts.uid);
}
export async function loadHookRunner(facts) {
    return (await import("../deploy/hooks.js")).nodeHookRunner(facts.platform);
}
export async function loadExecSpawner(facts) {
    return (await import("../exec/runner.js")).nodeExecSpawner(facts.platform);
}
export async function loadCheckoutProbe() {
    return (await import("../exec/binding.js")).GIT_CHECKOUT;
}
export async function loadRuntimeProbe(facts) {
    return (await import("../exec/runtime-pin.js")).processRuntimeProbe(facts.platform, facts.execPath, facts.version);
}
export async function loadChatWebhook() {
    return (await import("../core/webhook.js")).chatWebhook();
}
export async function loadOwnerProof(facts) {
    const { nodeLoadedModules, systemOwnerProof } = await import("../owner-proof/system.js");
    return systemOwnerProof({ platform: facts.platform, runner: nodeProgramRunner, loadedModules: nodeLoadedModules });
}
/** Every few-command port, each wrapped to run its loader at its first call; building them loads nothing. */
export function nodeDeferredPorts(facts) {
    return {
        overlayPackages: deferredFunction(loadOverlayPackages.bind(undefined, facts)),
        steps: deferredStepRunner(loadStepRunner.bind(undefined, facts)),
        terminalPrograms: deferredTerminalPrograms(loadTerminalPrograms.bind(undefined, facts)),
        terminalHosts: deferredTerminalHosts(loadTerminalHosts.bind(undefined, facts)),
        http: deferredHttpClient(loadHttpClient),
        releaseVerifier: deferredFunction(loadReleaseVerifier),
        releaseAttestations: deferredReleaseAttestations(loadReleaseAttestations),
        markExecutable: deferredFunction(loadMarkExecutable.bind(undefined, facts)),
        installMark: deferredInstallMark(loadInstallMark.bind(undefined, facts)),
        privateFolder: deferredPrivateFolder(loadPrivateFolder.bind(undefined, facts)),
        hooks: deferredHookRunner(loadHookRunner.bind(undefined, facts)),
        exec: {
            spawner: deferredExecSpawner(loadExecSpawner.bind(undefined, facts)),
            checkout: deferredCheckoutProbe(loadCheckoutProbe),
            runtime: deferredRuntimeProbe(loadRuntimeProbe.bind(undefined, facts)),
        },
        webhook: deferredChatWebhook(loadChatWebhook),
        ownerProof: deferredOwnerProof(loadOwnerProof.bind(undefined, facts)),
    };
}

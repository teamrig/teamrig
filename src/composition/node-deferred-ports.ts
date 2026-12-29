import { nodeFileBytes } from '../core/file-bytes.ts';
import { nodeFiles } from '../core/files.ts';
import { resolveKitHome, type Env } from '../core/home.ts';
import type { HttpClient } from '../core/http.ts';
import { realSleep } from '../core/lock.ts';
import { nodeProgramRunner } from '../core/program-runner.ts';
import type { ChatWebhook } from '../core/webhook.ts';
import type { StepRunner } from '../delivery/steps.ts';
import type { HookRunner } from '../deploy/hooks.ts';
import type { CheckoutProbe } from '../exec/binding.ts';
import type { ExecPorts } from '../exec/ports.ts';
import type { ExecSpawner } from '../exec/runner.ts';
import type { RuntimeProbe } from '../exec/runtime-pin.ts';
import type { InstallMark } from '../kit/install-mark.ts';
import type { BundleVerifier, ReleaseAttestations } from '../kit/kit-attestation.ts';
import type { OverlayPorts } from '../overlay/overlay-ports.ts';
import type { OwnerProofAdapters } from '../owner-proof/port.ts';
import type { MarkExecutable } from '../restore/cli-on-path.ts';
import type { ShellRunner } from '../test-run/shell.ts';
import type { ChatSource } from './chat-ports.ts';
import {
  deferredChatSource,
  deferredChatWebhook,
  deferredCheckoutProbe,
  deferredExecSpawner,
  deferredFunction,
  deferredHookRunner,
  deferredHttpClient,
  deferredInstallMark,
  deferredOwnerProof,
  deferredReleaseAttestations,
  deferredRuntimeProbe,
  deferredShellRunner,
  deferredStepRunner,
  deferredTerminalHosts,
  deferredTerminalPrograms,
} from './deferred-ports.ts';
import type { TerminalHostOps } from './terminal-host-repin.ts';
import type { TerminalPrograms } from './terminal-programs.ts';

/**
 * The node adapters of the ports only a few commands call (hooks, steps, test runs, exec, chats, the owner's proof, installs, release
 * checks), each loaded by its own `load<Port>` at the port's first call (T7036); serve's load through
 * cli/on-use-ports.ts (T7171). Apart from node-main.ts, which
 * every CLI start and every guard hook runs, so each loader is specced without a CLI run; this module imports each
 * adapter's module only as a type or through `import()`, which the closure spec holds.
 */

/** The process facts the loaders build their adapters from: `process` in the CLI, a spec's own values. */
export interface NodeProcessFacts {
  readonly env: Env;
  readonly userHome: string;
  readonly platform: NodeJS.Platform;
  readonly pid: number;
  readonly execPath: string;
  readonly version: string;
}

/** The few-command ports node-main.ts hands the runtime, each built at its first call. */
export interface NodeDeferredPorts {
  readonly overlayPackages: OverlayPorts['packages'];
  readonly steps: StepRunner;
  readonly shell: ShellRunner;
  readonly terminalPrograms: TerminalPrograms;
  readonly terminalHosts: TerminalHostOps;
  readonly http: HttpClient;
  readonly releaseVerifier: BundleVerifier;
  readonly releaseAttestations: ReleaseAttestations;
  readonly markExecutable: MarkExecutable;
  readonly installMark: InstallMark;
  readonly hooks: HookRunner;
  readonly exec: ExecPorts;
  readonly webhook: ChatWebhook;
  readonly chats: ChatSource;
  readonly ownerProof: OwnerProofAdapters;
}

export async function loadOverlayPackages(facts: NodeProcessFacts): Promise<OverlayPorts['packages']> {
  const [{ installedPackagesSource }, { loadOverlayPackages: loadPackages }] = await Promise.all([import('../overlay/installed.ts'), import('../overlay/packages.ts')]);
  return installedPackagesSource(nodeFiles(realSleep), resolveKitHome(facts.env, facts.userHome), loadPackages);
}

export async function loadStepRunner(facts: NodeProcessFacts): Promise<StepRunner> {
  return (await import('../delivery/steps.ts')).nodeStepRunner(facts.platform);
}

/** The shell `teamrig test` and `teamrig redact-exec` run a command line in. */
export async function loadShellRunner(facts: NodeProcessFacts): Promise<ShellRunner> {
  return (await import('../test-run/shell.ts')).nodeShellRunner({ platform: facts.platform });
}

export async function loadTerminalPrograms(facts: NodeProcessFacts): Promise<TerminalPrograms> {
  return (await import('./terminal-programs.ts')).nodeTerminalPrograms(resolveKitHome(facts.env, facts.userHome), facts.pid);
}

/** The owner's terminal host pins, read through files that wait out a busy lock: only `owner pin` and the host check use them. */
export async function loadTerminalHosts(facts: NodeProcessFacts): Promise<TerminalHostOps> {
  return (await import('./terminal-host-repin.ts')).nodeTerminalHosts(facts.env, facts.pid, nodeFileBytes(realSleep));
}

export async function loadHttpClient(): Promise<HttpClient> {
  return (await import('../core/http.ts')).nodeHttpClient();
}

export async function loadReleaseVerifier(): Promise<BundleVerifier> {
  return (await import('../kit/kit-attestation.ts')).sigstoreVerifier();
}

export async function loadReleaseAttestations(): Promise<ReleaseAttestations> {
  const [{ kitReleaseAttestations }, { nodeHttpClient }] = await Promise.all([import('./release-attestations.ts'), import('../core/http.ts')]);
  return kitReleaseAttestations(nodeHttpClient());
}

export async function loadMarkExecutable(facts: NodeProcessFacts): Promise<MarkExecutable> {
  return (await import('../restore/cli-on-path.ts')).nodeMarkExecutable(facts.platform);
}

export async function loadInstallMark(facts: NodeProcessFacts): Promise<InstallMark> {
  const { nodeInstallMark } = await import('../kit/install-mark.ts');
  return nodeInstallMark(facts.platform, facts.env['SystemRoot'], nodeProgramRunner);
}

export async function loadHookRunner(facts: NodeProcessFacts): Promise<HookRunner> {
  return (await import('../deploy/hooks.ts')).nodeHookRunner(facts.platform);
}

export async function loadExecSpawner(facts: NodeProcessFacts): Promise<ExecSpawner> {
  return (await import('../exec/runner.ts')).nodeExecSpawner(facts.platform);
}

export async function loadCheckoutProbe(): Promise<CheckoutProbe> {
  return (await import('../exec/binding.ts')).GIT_CHECKOUT;
}

export async function loadRuntimeProbe(facts: NodeProcessFacts): Promise<RuntimeProbe> {
  return (await import('../exec/runtime-pin.ts')).processRuntimeProbe(facts.platform, facts.execPath, facts.version);
}

export async function loadChatWebhook(): Promise<ChatWebhook> {
  return (await import('../core/webhook.ts')).chatWebhook();
}

export async function loadChatSource(): Promise<ChatSource> {
  return (await import('./chat-ports.ts')).shippedChats();
}

export async function loadOwnerProof(facts: NodeProcessFacts): Promise<OwnerProofAdapters> {
  const { nodeLoadedModules, systemOwnerProof } = await import('../owner-proof/system.ts');
  return systemOwnerProof({ platform: facts.platform, runner: nodeProgramRunner, loadedModules: nodeLoadedModules });
}

/** Every few-command port, each wrapped to run its loader at its first call; building them loads nothing. */
export function nodeDeferredPorts(facts: NodeProcessFacts): NodeDeferredPorts {
  return {
    overlayPackages: deferredFunction(loadOverlayPackages.bind(undefined, facts)),
    steps: deferredStepRunner(loadStepRunner.bind(undefined, facts)),
    shell: deferredShellRunner(loadShellRunner.bind(undefined, facts)),
    terminalPrograms: deferredTerminalPrograms(loadTerminalPrograms.bind(undefined, facts)),
    terminalHosts: deferredTerminalHosts(loadTerminalHosts.bind(undefined, facts)),
    http: deferredHttpClient(loadHttpClient),
    releaseVerifier: deferredFunction(loadReleaseVerifier),
    releaseAttestations: deferredReleaseAttestations(loadReleaseAttestations),
    markExecutable: deferredFunction(loadMarkExecutable.bind(undefined, facts)),
    installMark: deferredInstallMark(loadInstallMark.bind(undefined, facts)),
    hooks: deferredHookRunner(loadHookRunner.bind(undefined, facts)),
    exec: {
      spawner: deferredExecSpawner(loadExecSpawner.bind(undefined, facts)),
      checkout: deferredCheckoutProbe(loadCheckoutProbe),
      runtime: deferredRuntimeProbe(loadRuntimeProbe.bind(undefined, facts)),
    },
    webhook: deferredChatWebhook(loadChatWebhook),
    chats: deferredChatSource(loadChatSource),
    ownerProof: deferredOwnerProof(loadOwnerProof.bind(undefined, facts)),
  };
}

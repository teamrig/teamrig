import { once } from '../core/once.ts';
import type { HttpClient } from '../core/http.ts';
import type { ChatWebhook } from '../core/webhook.ts';
import type { StepRunner } from '../delivery/steps.ts';
import type { HookRunner } from '../deploy/hooks.ts';
import type { CheckoutProbe } from '../exec/binding.ts';
import type { ExecSpawner } from '../exec/runner.ts';
import type { RuntimeProbe } from '../exec/runtime-pin.ts';
import type { InstallMark } from '../kit/install-mark.ts';
import type { ReleaseAttestations } from '../kit/kit-attestation.ts';
import type { OwnerProofAdapter, OwnerProofAdapters } from '../owner-proof/port.ts';
import type { ShellRunner } from '../test-run/shell.ts';
import type { ChatSource } from './chat-ports.ts';
import type { TerminalHostOps } from './terminal-host-repin.ts';
import type { TerminalPrograms } from './terminal-programs.ts';

/**
 * Ports built only when first used (T7036). Every CLI start, each guard hook's included, runs node-main's composition
 * root; a port it builds there loads its module and that module's graph, though most runs, and every guard, never call
 * it. Each port here imports its real module only as a type, and loads it through `load` at its first call, once.
 * Only ports whose every member is async can wait for that load, so each wrapper below keeps its port's type whole.
 */

/** An async function whose real one `load` gives at the first call. */
export function deferredFunction<A extends readonly unknown[], R>(load: () => Promise<(...args: A) => Promise<R>>): (...args: A) => Promise<R> {
  const real = once(load);
  return async (...args) => (await real())(...args);
}

export function deferredHookRunner(load: () => Promise<HookRunner>): HookRunner {
  const real = once(load);
  return { run: async (request) => (await real()).run(request) };
}

export function deferredStepRunner(load: () => Promise<StepRunner>): StepRunner {
  const real = once(load);
  return { run: async (request, started) => (await real()).run(request, started) };
}

export function deferredShellRunner(load: () => Promise<ShellRunner>): ShellRunner {
  const real = once(load);
  return { run: async (request) => (await real()).run(request) };
}

export function deferredInstallMark(load: () => Promise<InstallMark>): InstallMark {
  const real = once(load);
  return {
    lift: async (paths) => (await real()).lift(paths),
    set: async (paths) => (await real()).set(paths),
  };
}

export function deferredHttpClient(load: () => Promise<HttpClient>): HttpClient {
  const real = once(load);
  return { send: async (request) => (await real()).send(request) };
}

export function deferredChatWebhook(load: () => Promise<ChatWebhook>): ChatWebhook {
  const real = once(load);
  return { post: async (url, content) => (await real()).post(url, content) };
}

/** Where the team's chat connectors come from: their ids and their ports, both from the one load. */
export function deferredChatSource(load: () => Promise<ChatSource>): ChatSource {
  const real = once(load);
  return {
    ids: async (config) => (await real()).ids(config),
    ports: async (config, deps) => (await real()).ports(config, deps),
  };
}

export function deferredReleaseAttestations(load: () => Promise<ReleaseAttestations>): ReleaseAttestations {
  const real = once(load);
  return { bundlesOf: async (sha256) => (await real()).bundlesOf(sha256) };
}

export function deferredExecSpawner(load: () => Promise<ExecSpawner>): ExecSpawner {
  const real = once(load);
  return { run: async (ask) => (await real()).run(ask) };
}

export function deferredCheckoutProbe(load: () => Promise<CheckoutProbe>): CheckoutProbe {
  const real = once(load);
  return {
    topLevel: async (dir) => (await real()).topLevel(dir),
    head: async (dir) => (await real()).head(dir),
    changes: async (dir) => (await real()).changes(dir),
    fileSha256: async (path) => (await real()).fileSha256(path),
  };
}

export function deferredRuntimeProbe(load: () => Promise<RuntimeProbe>): RuntimeProbe {
  const real = once(load);
  return {
    path: async () => (await real()).path(),
    current: async () => (await real()).current(),
  };
}

/** The pinned terminal programs' stage and run, both from the one load. */
export function deferredTerminalPrograms(load: () => Promise<TerminalPrograms>): TerminalPrograms {
  const real = once(load);
  return {
    stage: deferredFunction(async () => (await real()).stage),
    run: deferredFunction(async () => (await real()).run),
  };
}

/** The owner's terminal host pins: their four operations, all from the one load. */
export function deferredTerminalHosts(load: () => Promise<TerminalHostOps>): TerminalHostOps {
  const real = once(load);
  return {
    found: deferredFunction(async () => (await real()).found),
    pinned: deferredFunction(async () => (await real()).pinned),
    serves: deferredFunction(async () => (await real()).serves),
    prune: deferredFunction(async () => (await real()).prune),
  };
}

/** Each adapter `id` names, built by the real adapters at its first call; its id is known before. */
export function deferredOwnerProof(load: () => Promise<OwnerProofAdapters>): OwnerProofAdapters {
  const adapters = once(load);
  return (id) => {
    const real = once(async (): Promise<OwnerProofAdapter> => (await adapters())(id));
    return {
      id,
      readiness: async () => (await real()).readiness(),
      enrol: async (keyId) => (await real()).enrol(keyId),
      sign: async (keyId, digestHex) => (await real()).sign(keyId, digestHex),
    };
  };
}

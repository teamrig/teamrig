import type { ProgramRunner } from '../core/program-runner.ts';
import { type OwnerProofAdapters, unprovedOwnerProof } from './port.ts';
import { systemRootOfLoadedModules } from './system-root.ts';
import { WINDOWS_HELLO_MAX_BYTES, WINDOWS_HELLO_TIMEOUT_MS, windowsHelloOwnerProof } from './windows-hello.ts';

export interface SystemOwnerProofPorts {
  readonly platform: NodeJS.Platform;
  /** Builds the runner an adapter runs its program with, under that adapter's own time and output limits. */
  readonly runner: (timeoutMs: number, maxBytes: number) => ProgramRunner;
  /** The paths of the system modules this process loaded; read only when an adapter needs them. */
  readonly loadedModules: () => readonly string[];
}

/**
 * The owner's proof adapter teamrig runs for each id on this system (T4758, T5967): Windows Hello on Windows, with its
 * runner built under WINDOWS_HELLO_TIMEOUT_MS and WINDOWS_HELLO_MAX_BYTES and its Windows folder read from the loaded
 * modules, never the environment (security read T5962 N1, N2). Every other id, or Windows Hello off Windows, stays
 * unproved, so its owner-only acts keep the decision queue.
 */
export function systemOwnerProof(ports: SystemOwnerProofPorts): OwnerProofAdapters {
  return (id) => {
    if (id !== 'windows-hello' || ports.platform !== 'win32') return unprovedOwnerProof(id);
    return windowsHelloOwnerProof({
      run: ports.runner(WINDOWS_HELLO_TIMEOUT_MS, WINDOWS_HELLO_MAX_BYTES),
      systemRoot: systemRootOfLoadedModules(ports.loadedModules()),
    });
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The module paths a Node diagnostic report lists under `sharedObjects`; none for any other shape. */
export function loadedModulesOfReport(report: unknown): readonly string[] {
  if (!isRecord(report)) return [];
  const shared: unknown = report['sharedObjects'];
  if (!Array.isArray(shared)) return [];
  return shared.filter((path: unknown): path is string => typeof path === 'string');
}

/** The system modules this Node process loaded, from its diagnostic report (written to no file). */
export function nodeLoadedModules(): readonly string[] {
  return loadedModulesOfReport(process.report.getReport());
}

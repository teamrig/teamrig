import type { TerminalPrograms } from './terminal-kit.ts';

/**
 * The terminal programs, built only at the first stage or run. Every CLI run builds its runtime, a guard hook's too,
 * but only `teamrig conformance terminal` stages or runs a terminal program; built eagerly, the protocol adapters and
 * the conformance contract behind them load on every hook (T6351). `load` is called once, at the first use, and a
 * load that failed is tried again at the next.
 */
export function lazyTerminalPrograms(load: () => Promise<TerminalPrograms>): TerminalPrograms {
  let loading: Promise<TerminalPrograms> | undefined;
  const programs = (): Promise<TerminalPrograms> => {
    loading ??= load().catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
    return loading;
  };
  return {
    stage: async (bytes, sha256, name) => (await programs()).stage(bytes, sha256, name),
    run: async (request) => (await programs()).run(request),
  };
}

import { join } from 'node:path';
import { PROTOCOL_OUTPUT_CAP_BYTES, PROTOCOL_TIME_LIMIT_MS, type PinnedRunPorts } from '../adapters/terminals/protocol/spawn.ts';
import { privateStage } from '../adapters/terminals/protocol/stage.ts';
import { nodeProgramRunner } from '../core/program-runner.ts';

/**
 * How the kit stages and runs a pinned terminal program: the real ones wired by the CLI, a spec's fakes. Apart from
 * terminal-kit.ts, which loads the conformance kit, so every CLI start (each hook's too) wires these without it (T6807).
 */
export type TerminalPrograms = Pick<PinnedRunPorts, 'stage' | 'run'>;

/** The real ones: copies staged under `<kitHome>/terminal-programs`, each run held to the protocol's time and output limits. */
export function nodeTerminalPrograms(kitHome: string, pid: number): TerminalPrograms {
  return {
    stage: privateStage(join(kitHome, 'terminal-programs'), String(pid)),
    run: nodeProgramRunner(PROTOCOL_TIME_LIMIT_MS, PROTOCOL_OUTPUT_CAP_BYTES),
  };
}

import { join } from 'node:path';
import { PROTOCOL_OUTPUT_CAP_BYTES, PROTOCOL_TIME_LIMIT_MS } from "../adapters/terminals/protocol/spawn.js";
import { privateStage } from "../adapters/terminals/protocol/stage.js";
import { nodeProgramRunner } from "../core/program-runner.js";
/** The real ones: copies staged under `<kitHome>/terminal-programs`, each run held to the protocol's time and output limits. */
export function nodeTerminalPrograms(kitHome, pid) {
    return {
        stage: privateStage(join(kitHome, 'terminal-programs'), String(pid)),
        run: nodeProgramRunner(PROTOCOL_TIME_LIMIT_MS, PROTOCOL_OUTPUT_CAP_BYTES),
    };
}

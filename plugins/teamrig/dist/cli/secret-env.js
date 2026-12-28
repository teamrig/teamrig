import { secretEnvInForce } from "../core/secret-env.js";
import { terminalInsideVariables } from "../open/open-tab.js";
import { reliedVariablesOf } from "./host.js";
/** The variables no terminal host may have left out, as the adapters declare them: the AI CLI hosts' and the terminals'. */
export async function neededVariablesOf(runtime) {
    return { names: reliedVariablesOf(runtime), terminals: await terminalInsideVariables() };
}
/**
 * The variables the team's terminal hosts keep a secret in, which teamrig leaves out of the team's commands it starts,
 * as it does the credentials (core/child-env.ts): the lists the owner pinned, of every pinned host, as a session may
 * run in any of them. The pin a host had before does not count. A team that pinned no list loads no declaration.
 */
export async function hiddenVariablesOf(runtime, config) {
    const lists = Object.values(config.terminalHosts).map((pin) => pin.secretEnv ?? []);
    return lists.every((list) => list.length === 0) ? [] : secretEnvInForce(lists, await neededVariablesOf(runtime));
}

import { errorMessage, isRecord } from "../core/guards.js";
import { importModule, loadConnector } from "./loader.js";
import { teamChatConnectors } from "./team-connectors.js";
function isChatPort(value) {
    return isRecord(value) && ['start', 'send', 'poll'].every((call) => typeof value[call] === 'function');
}
/** Builds each chat connector `config.connectors` names from `deps` (narrowed to ChatDeps by the adapter's own wrapper). */
export async function chatPortsOf(config, deps, importer = importModule) {
    const ports = {};
    const problems = [];
    for (const [id, section] of Object.entries(config.connectors)) {
        const load = await loadConnector(id, importer);
        if (load.kind === 'refused' || !load.value.declaration.kinds.includes('chat')) {
            // A refused load is the config check's to report; a tracker or code host is not this function's.
            continue;
        }
        const sectionProblems = [];
        try {
            const build = load.value.configure(isRecord(section) ? section : {}, (key, problem) => sectionProblems.push(`${key}: ${problem}`));
            if (sectionProblems.length > 0) {
                problems.push(`chat connector ${id} not started: its section has problems (${sectionProblems.join('; ')})`);
                continue;
            }
            const built = build(deps);
            const port = isRecord(built) ? built['chat'] : undefined;
            if (isChatPort(port)) {
                // Loaded here, since a guard's start reads this module and builds no chat port.
                const { heldChat } = await import("../outside-text/held-chat.js");
                ports[id] = heldChat(load.value.declaration.name, port);
            }
            else {
                problems.push(`chat connector ${id} not started: its adapter builds no chat port`);
            }
        }
        catch (error) {
            problems.push(`chat connector ${id} not started: ${errorMessage(error)}`);
        }
    }
    return { ports, problems };
}
/** The chat connectors teamrig ships, read from the adapter table; a tracker's or a code host's adapter is never loaded. */
export function shippedChats(importer = importModule) {
    const ids = (config) => teamChatConnectors(config, importer);
    return {
        ids,
        ports: async (config, deps) => {
            const chat = new Set(await ids(config));
            return chatPortsOf({ connectors: Object.fromEntries(Object.entries(config.connectors).filter(([id]) => chat.has(id))) }, deps, importer);
        },
    };
}
/** No chat connector: a run that sends no notice. */
export const NO_CHATS = {
    ids: () => Promise.resolve([]),
    ports: () => Promise.resolve({ ports: {}, problems: [] }),
};

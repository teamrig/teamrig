import type { KitConfig } from '../config/types.ts';
import { errorMessage, isRecord } from '../core/guards.ts';
import type { ChatPort, ConnectorDeps } from '../plugin-api/index.ts';
import { importModule, loadConnector, type ModuleImporter } from './loader.ts';
import { teamChatConnectors } from './team-connectors.ts';

/**
 * The team's chat ports (#2473): one per configured connector section whose adapter declares the chat kind, built
 * from its section and checked as a tracker's is (`heldChat`). A section that does not load, has a problem or builds no chat port is left out with one line for
 * the lead, naming the connector and the key, never a value; the other connectors still send.
 */
export interface ChatPorts {
  readonly ports: Readonly<Record<string, ChatPort>>;
  readonly problems: readonly string[];
}

function isChatPort(value: unknown): value is ChatPort {
  return isRecord(value) && ['start', 'send', 'poll'].every((call) => typeof value[call] === 'function');
}

/** Builds each chat connector `config.connectors` names from `deps` (narrowed to ChatDeps by the adapter's own wrapper). */
export async function chatPortsOf(config: Pick<KitConfig, 'connectors'>, deps: ConnectorDeps, importer: ModuleImporter = importModule): Promise<ChatPorts> {
  const ports: Record<string, ChatPort> = {};
  const problems: string[] = [];
  for (const [id, section] of Object.entries(config.connectors)) {
    const load = await loadConnector(id, importer);
    if (load.kind === 'refused' || !load.value.declaration.kinds.includes('chat')) {
      // A refused load is the config check's to report; a tracker or code host is not this function's.
      continue;
    }
    const sectionProblems: string[] = [];
    try {
      const build = load.value.configure(isRecord(section) ? section : {}, (key, problem) => sectionProblems.push(`${key}: ${problem}`));
      if (sectionProblems.length > 0) {
        problems.push(`chat connector ${id} not started: its section has problems (${sectionProblems.join('; ')})`);
        continue;
      }
      const built: unknown = build(deps);
      const port = isRecord(built) ? built['chat'] : undefined;
      if (isChatPort(port)) {
        // Loaded here, since a guard's start reads this module and builds no chat port.
        const { heldChat } = await import('../outside-text/held-chat.ts');
        ports[id] = heldChat(load.value.declaration.name, port);
      } else {
        problems.push(`chat connector ${id} not started: its adapter builds no chat port`);
      }
    } catch (error) {
      problems.push(`chat connector ${id} not started: ${errorMessage(error)}`);
    }
  }
  return { ports, problems };
}

/**
 * Where a run's chat connectors come from: the ids of the configured sections that are chat connectors (cheap: the
 * declarations alone, so a hook that ticks can ask), and their ports built. A spec hands its own fakes.
 */
export interface ChatSource {
  readonly ids: (config: Pick<KitConfig, 'connectors'>) => Promise<readonly string[]>;
  readonly ports: (config: Pick<KitConfig, 'connectors'>, deps: ConnectorDeps) => Promise<ChatPorts>;
}

/** The chat connectors teamrig ships, read from the adapter table; a tracker's or a code host's adapter is never loaded. */
export function shippedChats(importer: ModuleImporter = importModule): ChatSource {
  const ids = (config: Pick<KitConfig, 'connectors'>): Promise<readonly string[]> => teamChatConnectors(config, importer);
  return {
    ids,
    ports: async (config, deps) => {
      const chat = new Set(await ids(config));
      return chatPortsOf({ connectors: Object.fromEntries(Object.entries(config.connectors).filter(([id]) => chat.has(id))) }, deps, importer);
    },
  };
}

/** No chat connector: a run that sends no notice. */
export const NO_CHATS: ChatSource = {
  ids: () => Promise.resolve([]),
  ports: () => Promise.resolve({ ports: {}, problems: [] }),
};

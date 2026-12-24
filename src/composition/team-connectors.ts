import type { KitConfig } from '../config/types.ts';
import type { ConnectorDeclaration } from '../plugin-api/index.ts';
import type { LevelNames } from '../register/level-names.ts';
import { importModule, readDeclarations, type ModuleImporter } from './loader.ts';

/** The part of the team config that says which connectors the team uses, and where. */
export type ConnectorsConfig = Pick<KitConfig, 'github' | 'connectors'>;

/** The connector ids a team works with: GitHub while it imports any repository, and each section under `connectors`. */
export function teamConnectors(config: ConnectorsConfig): ReadonlySet<string> {
  return new Set([...(config.github.repos.length > 0 ? ['github'] : []), ...Object.keys(config.connectors)]);
}

/**
 * The places the team config lists for the connector `id`, as its ports write a place: `github.repos` for GitHub, whose
 * places have a key of their own, else `targets`, the ones the connector's ports read from its section.
 */
export function listedPlaces(config: ConnectorsConfig, id: string, targets: readonly string[] = []): readonly string[] {
  return id === 'github' ? config.github.repos : targets;
}

/**
 * The level names `levels.names: auto` shows: those of the one tracker in use that declares them. Null when none
 * does, and when several do, as no one tracker's words then fit all the team's work: the team sees the default set
 * until it names a preset or its own map.
 */
export function trackerLevelNames(declarations: readonly ConnectorDeclaration[], inUse: ReadonlySet<string>): LevelNames | null {
  const named = declarations.flatMap((declaration) =>
    inUse.has(declaration.id) && declaration.kinds.includes('tracker') && declaration.levelNames !== undefined ? [declaration.levelNames] : [],
  );
  const [only, ...more] = named;
  return only !== undefined && more.length === 0 ? only : null;
}

/** trackerLevelNames of the team's connectors, read from each adapter's declaration; one that does not load names none. */
export async function connectorLevelNames(config: KitConfig, importer: ModuleImporter = importModule): Promise<LevelNames | null> {
  const { connectors } = await readDeclarations(importer);
  const loaded = connectors.flatMap((load) => (load.kind === 'loaded' ? [load.value] : []));
  return trackerLevelNames(loaded, teamConnectors(config));
}

/** The ids of the team's configured connector sections whose adapter declares the chat kind (#2473), in config order. */
export function chatConnectorIds(declarations: readonly ConnectorDeclaration[], config: Pick<KitConfig, 'connectors'>): readonly string[] {
  const chat = new Set(declarations.filter((declaration) => declaration.kinds.includes('chat')).map((declaration) => declaration.id));
  return Object.keys(config.connectors).filter((id) => chat.has(id));
}

/** chatConnectorIds read from each adapter's declaration; one that does not load is no chat connector. */
export async function teamChatConnectors(config: Pick<KitConfig, 'connectors'>, importer: ModuleImporter = importModule): Promise<readonly string[]> {
  const { connectors } = await readDeclarations(importer);
  return chatConnectorIds(connectors.flatMap((load) => (load.kind === 'loaded' ? [load.value] : [])), config);
}

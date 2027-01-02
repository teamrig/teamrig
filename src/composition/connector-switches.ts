import { declaration as github } from '../adapters/connectors/github/declaration.ts';
import { declaration as jira } from '../adapters/connectors/jira/declaration.ts';
import { declaration as local } from '../adapters/connectors/local/declaration.ts';
import { declaration as telegram } from '../adapters/connectors/telegram/declaration.ts';
import type { ConnectorDeclaration } from '../plugin-api/index.ts';

/**
 * The declarations of the connectors teamrig ships, one per row of CONNECTOR_ADAPTERS: read without loading a
 * connector, so a command that only needs a connector's off switches reads them before any team config does.
 */
export const SHIPPED_CONNECTOR_DECLARATIONS: readonly ConnectorDeclaration[] = [github, jira, local, telegram];

/** The older off switches the shipped connector of `id` declares (connector-off.ts reads them first), none for another id. */
export function olderOffSwitchesOf(id: string): readonly string[] {
  return SHIPPED_CONNECTOR_DECLARATIONS.find((declaration) => declaration.id === id)?.olderOffSwitches ?? [];
}

/**
 * Every older off switch a shipped connector declares: settings of the machine, which a queued step takes from its
 * dispatcher as it takes every `TEAMRIG_CONNECTOR_<ID>` (core/child-env.ts, T7104).
 */
export const OLDER_OFF_SWITCHES: readonly string[] = SHIPPED_CONNECTOR_DECLARATIONS.flatMap((declaration) => declaration.olderOffSwitches ?? []);

import { declaration as github } from "../adapters/connectors/github/declaration.js";
import { declaration as jira } from "../adapters/connectors/jira/declaration.js";
import { declaration as local } from "../adapters/connectors/local/declaration.js";
/**
 * The declarations of the connectors teamrig ships, one per row of CONNECTOR_ADAPTERS: read without loading a
 * connector, so a command that only needs a connector's off switches reads them before any team config does.
 */
export const SHIPPED_CONNECTOR_DECLARATIONS = [github, jira, local];
/** The older off switches the shipped connector of `id` declares (connector-off.ts reads them first), none for another id. */
export function olderOffSwitchesOf(id) {
    return SHIPPED_CONNECTOR_DECLARATIONS.find((declaration) => declaration.id === id)?.olderOffSwitches ?? [];
}
/**
 * Every older off switch a shipped connector declares: settings of the machine, which a queued step takes from its
 * dispatcher as it takes every `TEAMRIG_CONNECTOR_<ID>` (core/child-env.ts, T7104).
 */
export const OLDER_OFF_SWITCHES = SHIPPED_CONNECTOR_DECLARATIONS.flatMap((declaration) => declaration.olderOffSwitches ?? []);

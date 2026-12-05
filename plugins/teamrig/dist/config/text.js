import { errorMessage, isRecord } from "../core/guards.js";
import { CONFIG_MIGRATIONS, migrateConfig } from "./migrate.js";
import { expandConfigHomePaths } from "./home-path.js";
import { parseConfig } from "./parse.js";
import { resolveProjectNames } from "./project-name.js";
import { CONFIG_VERSION } from "./types.js";
/**
 * Parses, migrates in memory and validates the text of a config file, the way every teamrig command reads it; `above`
 * is the team above's budget keys of the account's week, for those the file leaves unset (`AccountBudget`). Each path
 * key that starts with `~` comes back read from `home`, the user's home folder (`expandConfigHomePaths`), so no
 * reader ever sees the `~` and takes it for a relative folder; a project key naming a `delivery.repos` repository comes
 * back as its main checkout (`resolveProjectNames`).
 */
export function parseConfigText(text, home, migrations = CONFIG_MIGRATIONS, target = CONFIG_VERSION, above) {
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch (error) {
        return { status: 'unreadable', issue: { path: '', message: `not valid JSON: ${errorMessage(error)}` } };
    }
    if (!isRecord(raw)) {
        return { status: 'unreadable', issue: { path: '', message: 'expected a JSON object at the top level' } };
    }
    const migration = migrateConfig(raw, target, migrations);
    switch (migration.kind) {
        case 'invalid':
            return { status: 'unreadable', issue: { path: 'configVersion', message: migration.message } };
        case 'newer': {
            const { config, issues, warnings } = parsedFrom(raw, home, above);
            return { status: 'loaded', config, issues, warnings, newerVersion: migration.version };
        }
        case 'current': {
            const { config, issues, warnings } = parsedFrom(migration.config, home, above);
            return { status: 'loaded', config, issues, warnings };
        }
        case 'migrated': {
            const { config, issues, warnings } = parsedFrom(migration.config, home, above);
            const pending = {
                fromVersion: migration.fromVersion,
                toVersion: migration.version,
                changes: migration.changes,
                firstRelease: migration.firstRelease,
                migrated: migration.config,
            };
            return { status: 'loaded', config, issues, warnings, pending };
        }
    }
}
/** `raw` validated (`parseConfig`), its path keys read from `home`, then its project names as their checkouts. */
function parsedFrom(raw, home, above) {
    const parse = parseConfig(raw, above);
    return { ...parse, config: resolveProjectNames(expandConfigHomePaths(parse.config, home)) };
}

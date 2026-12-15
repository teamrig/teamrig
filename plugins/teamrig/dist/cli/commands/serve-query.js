import { UsageError } from "../args.js";
import { RefusedError } from "../runtime.js";
/**
 * A query as a command's parsed command line, `--json` implied, so every check and every word of a refusal is the
 * command's own. A key the command does not take, or one given twice, is refused as its flags are. `positionalsKey`
 * names the key whose comma-separated value the command takes as its words, as `read` takes its documents.
 */
export function queryArgsOf(command, query, accepted, positionalsKey) {
    const flags = new Map();
    let positionals = [];
    for (const [key, value] of query) {
        if (!accepted.has(key)) {
            throw new UsageError(`unknown query key "${key}"; ${command} takes ${[...accepted].join(', ')}`);
        }
        if (query.getAll(key).length > 1) {
            throw new UsageError(`query key ${key} is given twice`);
        }
        if (key === positionalsKey) {
            positionals = value === '' ? [] : value.split(',');
        }
        else {
            flags.set(key, value);
        }
    }
    return { command, positionals, flags, switches: new Set(['json']), rest: [], help: false, common: new Map() };
}
/** A command's usage or refusal as a query's outcome; any other failure is the service's own and is thrown on. */
export function queryRefusalOf(error) {
    if (error instanceof UsageError) {
        return { kind: 'usage', message: error.message };
    }
    if (error instanceof RefusedError) {
        return { kind: 'refused', message: error.message };
    }
    throw error;
}

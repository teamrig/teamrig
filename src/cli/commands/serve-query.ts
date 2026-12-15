import { UsageError, type ParsedArgs } from '../args.ts';
import { RefusedError } from '../runtime.ts';

/** Where a query's words went: a refusal in the words of the command whose flags the query maps onto. */
export type QueryRefusal = { readonly kind: 'usage'; readonly message: string } | { readonly kind: 'refused'; readonly message: string };

/**
 * A query as a command's parsed command line, `--json` implied, so every check and every word of a refusal is the
 * command's own. A key the command does not take, or one given twice, is refused as its flags are. `positionalsKey`
 * names the key whose comma-separated value the command takes as its words, as `read` takes its documents.
 */
export function queryArgsOf(command: string, query: URLSearchParams, accepted: ReadonlySet<string>, positionalsKey?: string): ParsedArgs {
  const flags = new Map<string, string>();
  let positionals: string[] = [];
  for (const [key, value] of query) {
    if (!accepted.has(key)) {
      throw new UsageError(`unknown query key "${key}"; ${command} takes ${[...accepted].join(', ')}`);
    }
    if (query.getAll(key).length > 1) {
      throw new UsageError(`query key ${key} is given twice`);
    }
    if (key === positionalsKey) {
      positionals = value === '' ? [] : value.split(',');
    } else {
      flags.set(key, value);
    }
  }
  return { command, positionals, flags, switches: new Set(['json']), rest: [], help: false, common: new Map() };
}

/** A command's usage or refusal as a query's outcome; any other failure is the service's own and is thrown on. */
export function queryRefusalOf(error: unknown): QueryRefusal {
  if (error instanceof UsageError) {
    return { kind: 'usage', message: error.message };
  }
  if (error instanceof RefusedError) {
    return { kind: 'refused', message: error.message };
  }
  throw error;
}

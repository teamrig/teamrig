import { UsageError, type ParsedArgs } from '../args.ts';
import { RefusedError, type CliRuntime } from '../runtime.ts';
import type { ReadAnswers, ReadOutcome } from '../../serve/read-route.ts';
import { answersOf, requestOf, type AnswerCache } from './read.ts';

/** The query key that lists the documents, which `read` takes as its words. */
const DOCUMENTS_KEY = 'documents';

/** The flags of `teamrig read` a query may give, each once and by the same name: every one but `--json`, which is implied. */
export const READ_QUERY_FLAGS = ['team', 'session', 'owner', 'since', 'conversation', 'unless', 'interface', 'task', 'range', 'max-bytes', 'after', 'finished-within'] as const;

const ACCEPTED: ReadonlySet<string> = new Set([DOCUMENTS_KEY, ...READ_QUERY_FLAGS]);

/**
 * `GET /api/read`'s read side: the query becomes the command line `read` would get, so every check and every word of
 * a refusal is `read`'s own, then it is answered in the `kit` reach with the service's cache. The service's own
 * environment is never read for a flag: the asker is who the query names, never the session the service started in.
 */
export function serveReadAnswers(runtime: CliRuntime, cache: AnswerCache): ReadAnswers {
  return async (query) => {
    try {
      const request = requestOf(argsOf(query), {});
      return { kind: 'answers', answers: await answersOf(request, runtime, { reach: 'kit', cache }) };
    } catch (error) {
      return outcomeOf(error);
    }
  };
}

function outcomeOf(error: unknown): ReadOutcome {
  if (error instanceof UsageError) {
    return { kind: 'usage', message: error.message };
  }
  if (error instanceof RefusedError) {
    return { kind: 'refused', message: error.message };
  }
  throw error;
}

/** A query as `read`'s parsed command line; a key `read` does not take, or one given twice, is refused as its flags are. */
function argsOf(query: URLSearchParams): ParsedArgs {
  const flags = new Map<string, string>();
  let documents: string[] = [];
  for (const [key, value] of query) {
    if (!ACCEPTED.has(key)) {
      throw new UsageError(`unknown query key "${key}"; a read takes ${[...ACCEPTED].join(', ')}`);
    }
    if (query.getAll(key).length > 1) {
      throw new UsageError(`query key ${key} is given twice`);
    }
    if (key === DOCUMENTS_KEY) {
      documents = value === '' ? [] : value.split(',');
    } else {
      flags.set(key, value);
    }
  }
  return { command: 'read', positionals: documents, flags, switches: new Set(['json']), rest: [], help: false, common: new Map() };
}

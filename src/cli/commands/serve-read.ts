import type { CliRuntime } from '../runtime.ts';
import type { ReadAnswers } from '../../serve/read-route.ts';
import { answersOf, requestOf, type AnswerCache } from './read.ts';
import { queryArgsOf, queryRefusalOf } from './serve-query.ts';

/** The query key that lists the documents, which `read` takes as its words. */
const DOCUMENTS_KEY = 'documents';

/** The flags of `teamrig read` a query may give, each once and by the same name: every one but `--json`, which is implied. */
export const READ_QUERY_FLAGS = ['team', 'session', 'owner', 'since', 'conversation', 'unless', 'interface', 'task', 'range', 'max-bytes', 'after', 'finished-within', 'turns-of'] as const;

const ACCEPTED: ReadonlySet<string> = new Set([DOCUMENTS_KEY, ...READ_QUERY_FLAGS]);

/**
 * `GET /api/read`'s read side: the query becomes the command line `read` would get, so every check and every word of
 * a refusal is `read`'s own, then it is answered in the `kit` reach with the service's cache. The service's own
 * environment is never read for a flag: the asker is who the query names, never the session the service started in.
 */
export function serveReadAnswers(runtime: CliRuntime, cache: AnswerCache): ReadAnswers {
  return async (query) => {
    try {
      const request = requestOf(queryArgsOf('read', query, ACCEPTED, DOCUMENTS_KEY), {});
      return { kind: 'answers', answers: await answersOf(request, runtime, { reach: 'kit', cache }) };
    } catch (error) {
      return queryRefusalOf(error);
    }
  };
}

import { jsonLinesAnswer, textAnswer, type Route } from './app.ts';

/** Where `GET /api/read` reads. */
export const READ_PATH = '/api/read';

/**
 * What a read's query came to: the answers, one per document asked, or why the whole read is refused, in the words
 * `teamrig read` says it in (`usage` for a query it cannot take, `refused` for one it will not serve).
 */
export type ReadOutcome =
  | { readonly kind: 'answers'; readonly answers: readonly object[] }
  | { readonly kind: 'usage'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string };

/** The read side the route serves: `read`'s own code behind a port, so the service holds no register logic. */
export type ReadAnswers = (query: URLSearchParams) => Promise<ReadOutcome>;

/**
 * `GET /api/read` (docs/design/serve.md, Reads): the answers as JSON lines, exactly as `teamrig read --json` writes
 * them, or a 400 with the words `read` would say. Only GET reads: a read changes nothing.
 */
export function readRoute(answers: ReadAnswers): Route {
  return async (request) => {
    if (request.method !== 'GET') {
      return textAnswer(405, 'GET only\n');
    }
    const outcome = await answers(request.query);
    switch (outcome.kind) {
      case 'answers':
        return jsonLinesAnswer(200, outcome.answers);
      case 'usage':
        return textAnswer(400, `${outcome.message}\n`);
      case 'refused':
        return textAnswer(400, `REFUSED ${outcome.message}\n`);
    }
  };
}

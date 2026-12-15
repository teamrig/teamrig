import { jsonLinesAnswer, textAnswer } from "./app.js";
/** Where `GET /api/read` reads. */
export const READ_PATH = '/api/read';
/**
 * `GET /api/read` (docs/design/serve.md, Reads): the answers as JSON lines, exactly as `teamrig read --json` writes
 * them, or a 400 with the words `read` would say. Only GET reads: a read changes nothing.
 */
export function readRoute(answers) {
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

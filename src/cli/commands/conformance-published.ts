import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isRecord, stringField, type JsonRecord } from '../../core/guards.ts';
import type { StarterWatch } from '../../delivery/starter-watch.ts';
import { INTERFACE_VERSION } from '../../interface/index.ts';
import { loadedConfig, openKit, rosterOf } from '../kit.ts';
import { EXIT, type CliRuntime, type ProcessExit } from '../runtime.ts';
import { PUBLISHED_INDEX } from './events-publish.ts';
import { PUBLISHED_DOCUMENTS, PUBLISHED_FINISHED_WITHIN_DAYS } from './read.ts';

/** Runs one teamrig command line in this process, as the CLI does. */
export type RunCommand = (argv: readonly string[], runtime: CliRuntime) => Promise<ProcessExit>;

/**
 * Runs the real `events --publish` over a scripted home for one pass, and says where what it wrote differs from what
 * `read` answers of the same home (T5960): each line names the document and the difference, and none means they agree.
 * `runtime` is the scripted home's own: its variables, a fixed clock and every outward port shut.
 *
 * A publisher removes its index as it ends, so the comparison runs in its first wait, which comes after its first
 * pass has written every document, and then ends it. A publisher that ends before that wait published nothing to
 * compare, which is a problem of its own, never a pass.
 */
export async function publishedProblems(runtime: CliRuntime, team: string, run: RunCommand): Promise<readonly string[]> {
  const stop = new AbortController();
  const compared: (readonly string[])[] = [];
  const code = await run(['events', '--json', '--publish'], {
    ...runtime,
    starters: startersUntil(stop.signal),
    sleep: async () => {
      try {
        compared.push(await differences(runtime, team, run));
      } finally {
        stop.abort();
      }
    },
  });
  const [problems] = compared;
  if (problems === undefined) {
    return [`index: events --publish ended with exit ${code} before it published; its own line above says why`];
  }
  return code === EXIT.ok ? problems : [...problems, `index: events --publish exited ${code}`];
}

/** A watch with no starter to lose, which ends its run once `stop` aborts. */
function startersUntil(stop: AbortSignal): StarterWatch {
  return {
    watch: async () => ({ starters: [], stop, ended: () => undefined, tabAlive: () => false, close: () => undefined }),
  };
}

async function differences(runtime: CliRuntime, team: string, run: RunCommand): Promise<readonly string[]> {
  const kit = await openKit(runtime, team);
  const { ids } = await rosterOf(runtime, kit, loadedConfig(kit).config);
  const folder = kit.paths.published;
  const problems: string[] = [];

  const days = String(PUBLISHED_FINISHED_WITHIN_DAYS);
  const answers = await answersTo(['read', ...PUBLISHED_DOCUMENTS, '--json', '--finished-within', days], runtime, run);
  const documents = new Map<string, unknown>();
  for (const [at, document] of PUBLISHED_DOCUMENTS.entries()) {
    const answer = answers[at];
    documents.set(document, answer?.['revision']);
    const problem = documentProblem(recordOf(await runtime.files.read(join(folder, `${document}.json`))), answer);
    if (problem !== undefined) {
      problems.push(`${document}: ${problem}`);
    }
  }

  const inboxes = new Map<string, unknown>();
  for (const session of ids) {
    const [answer] = await answersTo(['read', 'inbox', '--json', '--session', session], runtime, run);
    inboxes.set(session, answer?.['revision']);
  }

  const index = recordOf(await runtime.files.read(join(folder, PUBLISHED_INDEX)));
  if (index === undefined) {
    return [...problems, 'index: it is missing or no JSON object'];
  }
  if (index['interface'] !== INTERFACE_VERSION) {
    problems.push(`index: it names interface ${JSON.stringify(index['interface'])}, not ${INTERFACE_VERSION}`);
  }
  return [
    ...problems,
    ...rowProblems(index['documents'], 'document', documents),
    ...rowProblems(index['inbox'], 'session', inboxes).map((problem) => `inbox of ${problem}`),
  ];
}

/** The JSON lines a `read` answers, in the order asked; its other lines go where the runtime's do. */
async function answersTo(argv: readonly string[], runtime: CliRuntime, run: RunCommand): Promise<readonly (JsonRecord | undefined)[]> {
  const lines: string[] = [];
  await run(argv, { ...runtime, out: { ...runtime.out, stdout: (line) => lines.push(line) } });
  return lines.map(recordOf);
}

/** How a published file differs from the answer `read` gives; undefined when they are the same. */
function documentProblem(published: JsonRecord | undefined, answer: JsonRecord | undefined): string | undefined {
  if (answer === undefined) {
    return 'read answered nothing to compare it with';
  }
  if (published === undefined) {
    return 'its file is missing or no JSON object';
  }
  const fields = [...new Set([...Object.keys(answer), ...Object.keys(published)])];
  const differing = fields.filter((field) => !isDeepStrictEqual(published[field], answer[field]));
  return differing.length === 0 ? undefined : `its file differs from what read answers in ${differing.join(', ')}`;
}

/** Where the index's rows, each named by `key`, are not exactly one for each of `expected` at its revision. */
function rowProblems(listed: unknown, key: 'document' | 'session', expected: ReadonlyMap<string, unknown>): readonly string[] {
  const rows: readonly unknown[] = Array.isArray(listed) ? listed : [];
  const revisions = new Map<string, unknown[]>();
  for (const row of rows) {
    const name = isRecord(row) ? stringField(row, key) : undefined;
    const held = revisions.get(name ?? '(unnamed)') ?? [];
    revisions.set(name ?? '(unnamed)', [...held, isRecord(row) ? row['revision'] : undefined]);
  }
  const extra = [...revisions.keys()].filter((name) => !expected.has(name)).map((name) => `${name}: the index names it, and it is not published`);
  const wrong = [...expected].flatMap(([name, revision]) => {
    const found = revisions.get(name) ?? [];
    if (found.length !== 1) {
      return [`${name}: the index names it ${found.length} times, not once`];
    }
    return typeof revision === 'string' && found[0] === revision
      ? []
      : [`${name}: the index has revision ${JSON.stringify(found[0])}, and read answers ${JSON.stringify(revision)}`];
  });
  return [...extra, ...wrong];
}

function recordOf(text: string | undefined): JsonRecord | undefined {
  if (text === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

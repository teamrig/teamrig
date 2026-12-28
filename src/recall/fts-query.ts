import { clipEnd } from '../core/clip.ts';
import type { Files } from '../core/files.ts';
import { errorMessage, isRecord, numberField, stringField } from '../core/guards.ts';
import { plainLine } from '../core/printable.ts';
import { IndexFolder, RECALL_FORMAT } from './index-folder.ts';
import { RECALL_SOURCES, type RecallAnswer, type RecallHit, type RecallOptions } from './recall-index.ts';
import { loadSqlite, type Sqlite } from './sqlite.ts';
import { newestRecords } from './superseded.ts';

/**
 * The lowest score of a hit, where a question's rarest possible word found once in a document of average length
 * scores about 1 (`scoreScale`). It lies just under what that word scores in a case record of 250 words among
 * thousands of short task notes. A first guess with two known limits: a document much longer than that needs more than
 * one match, and a long question clears it with everyday words alone, as a score is the sum over the question's words.
 */
export const RECALL_MIN_SCORE = 0.3;

/** What a word in a document's title counts beside one in its body. */
const TITLE_WEIGHT = 4;

/** The longest question taken, in different words, and the most hits given, so no caller can make one query costly. */
const WORDS_MAX = 64;
const HITS_MAX = 100;

/** The longest of a hit's two lines, and the words of the body around the match that its second line shows. */
const LINE_MAX = 200;
const NEAR_WORDS = 24;

type Database = InstanceType<Sqlite['DatabaseSync']>;

/** Answers a question from the index the pointer names. It opens the file read-only, and writes nothing anywhere. */
export async function queryFtsIndex(files: Files, path: string, text: string, options: RecallOptions): Promise<RecallAnswer> {
  const folder = new IndexFolder(files, path);
  // A build may remove the file between the read of the pointer and the open; the pointer then names a newer one.
  return (await answerOf(files, folder, text, options)) ?? (await answerOf(files, folder, text, options)) ?? { state: 'missing' };
}

/** The answer, or undefined when the file the pointer names is gone. */
async function answerOf(files: Files, folder: IndexFolder, text: string, options: RecallOptions): Promise<RecallAnswer | undefined> {
  const pointer = await folder.current();
  if (pointer.state !== 'read') {
    return pointer;
  }
  const path = folder.pathOf(pointer.file);
  let database: Database | undefined;
  try {
    const { DatabaseSync } = loadSqlite();
    database = new DatabaseSync(path, { readOnly: true });
    const format = numberOf(database.prepare('PRAGMA user_version').get(), 'user_version');
    if (format === 0) {
      return { state: 'damaged', why: 'the index file holds no format' };
    }
    return format === RECALL_FORMAT ? { state: 'answered', hits: hitsOf(database, text, options), builtAt: pointer.builtAt } : { state: 'other-format', format };
  } catch (error) {
    return (await isGone(files, path)) ? undefined : { state: 'damaged', why: errorMessage(error) };
  } finally {
    database?.close();
  }
}

async function isGone(files: Files, path: string): Promise<boolean> {
  try {
    return (await files.size(path)) === undefined;
  } catch {
    return false;
  }
}

function hitsOf(database: Database, text: string, { limit, minScore = RECALL_MIN_SCORE, kinds }: RecallOptions): readonly RecallHit[] {
  const match = matchOf(text);
  const most = Math.min(HITS_MAX, Math.max(0, Math.trunc(limit) || 0));
  if (match === undefined || most === 0) {
    return [];
  }
  const scale = scoreScale(numberOf(database.prepare('SELECT count(*) AS held FROM documents').get(), 'held'));
  const kindList = kinds === undefined ? null : JSON.stringify(kinds);
  // SQLite may drop a row id given to FTS5 beside MATCH, and then a row stands beside another document's match. CROSS
  // JOIN holds the order, words first, so no id of a document ever reaches FTS5.
  // bm25() gives a lower number for a better match.
  const found = database.prepare(`
    SELECT documents.id AS id, -bm25(words, ${TITLE_WEIGHT}, 1) AS worth FROM words CROSS JOIN documents ON documents.id = words.rowid
    WHERE words MATCH ? AND (? IS NULL OR documents.kind IN (SELECT value FROM json_each(?))) ORDER BY worth DESC, documents.id LIMIT ?
  `).all(match, kindList, kindList, most);
  const best = found.map((row) => ({ id: numberOf(row, 'id'), score: numberOf(row, 'worth') / scale })).filter(({ score }) => score >= minScore);
  if (best.length === 0) {
    return [];
  }
  // The plus keeps the ids out of FTS5's search too, and one statement reads every hit, as each walks all that matches.
  const rows = database.prepare(`
    SELECT documents.id AS id, source, path, size, changed_at, outside, at, documents.title AS title, documents.body AS body, record, model, snippet(words, 1, '', '', '...', ${NEAR_WORDS}) AS near
    FROM words CROSS JOIN documents ON documents.id = words.rowid WHERE words MATCH ? AND +words.rowid IN (SELECT value FROM json_each(?))
  `).all(match, JSON.stringify(best.map(({ id }) => id)));
  const rowOf = new Map(rows.map((row) => [numberOf(row, 'id'), row]));
  const pathOfNewer = newerPaths(database);
  return best.map(({ id, score }) => hitOf(rowOf.get(id), score, pathOfNewer));
}

function hitOf(row: unknown, score: number, pathOfNewer: (id: string) => string | undefined): RecallHit {
  const source = RECALL_SOURCES.find((name) => name === textOf(row, 'source'));
  if (source === undefined || !isRecord(row)) {
    throw new Error('the index names a source this teamrig does not know');
  }
  const title = textOf(row, 'title');
  const first = title === '' ? textOf(row, 'body').split('\n').find((line) => plainLine(line) !== '') ?? '' : title;
  const record = stringField(row, 'record');
  const model = stringField(row, 'model');
  const supersededBy = record === undefined ? undefined : pathOfNewer(record);
  return {
    path: textOf(row, 'path'),
    source,
    outside: numberOf(row, 'outside') !== 0,
    score,
    lines: [clipEnd(plainLine(first), LINE_MAX), clipEnd(plainLine(textOf(row, 'near')), LINE_MAX)],
    context: { at: numberOf(row, 'at'), ...(model === undefined ? {} : { model }) },
    indexed: { size: numberOf(row, 'size'), changedAt: numberOf(row, 'changed_at') },
    ...(supersededBy === undefined ? {} : { supersededBy }),
  };
}

/** What gives the path of the newest record that replaces a given one. */
function newerPaths(database: Database): (id: string) => string | undefined {
  const records = database.prepare('SELECT id, path, supersedes FROM records').all().map((row) => ({
    id: textOf(row, 'id'), path: textOf(row, 'path'), supersedes: textOf(row, 'supersedes').split(' ').filter((id) => id !== ''),
  }));
  const paths = new Map(records.map(({ id, path }) => [id, path]));
  const newest = newestRecords(records);
  return (id) => paths.get(newest(id) ?? '');
}

/**
 * The question as an FTS5 expression, or undefined when it holds no word: each word on its own, in quotes, so nothing
 * of the question is ever read as FTS5's syntax. Any of the words may match; bm25 ranks what holds more of them higher.
 */
function matchOf(text: string): string | undefined {
  const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [])].slice(0, WORDS_MAX);
  return words.length === 0 ? undefined : words.map((word) => `"${word}"`).join(' OR ');
}

/**
 * What bm25 weighs a word by that one of `held` documents holds: the most any word can weigh. bm25's own numbers grow
 * with the count of documents, so scores are divided by it, and one cut-off fits a small team and a large one.
 */
function scoreScale(held: number): number {
  return Math.max(1e-6, Math.log((held - 0.5) / 1.5));
}

function textOf(row: unknown, field: string): string {
  const value = isRecord(row) ? stringField(row, field) : undefined;
  if (value === undefined) {
    throw new Error(`the index holds no text in ${field}`);
  }
  return value;
}

function numberOf(row: unknown, field: string): number {
  const value = isRecord(row) ? numberField(row, field) : undefined;
  if (value === undefined) {
    throw new Error(`the index holds no number in ${field}`);
  }
  return value;
}

import { closeSync, openSync } from 'node:fs';
import type { ScreenedReads } from './documents.ts';
import { RECALL_FORMAT } from './index-folder.ts';
import type { RecallSourceName } from './recall-index.ts';
import { loadSqlite } from './sqlite.ts';

/**
 * `words` holds no text of its own: it indexes the title and body the `documents` rows keep, so nothing is stored
 * twice. A document's size and time of change are for a later update, which reads only what changed. A path twice in
 * one source is one row, so the counts show it.
 */
const SCHEMA = `
  CREATE TABLE documents (
    id INTEGER PRIMARY KEY, source TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, changed_at INTEGER NOT NULL,
    at INTEGER NOT NULL, outside INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
    record TEXT, kind TEXT, model TEXT, UNIQUE (source, path)
  );
  CREATE TABLE records (id TEXT PRIMARY KEY, path TEXT NOT NULL, supersedes TEXT NOT NULL);
  CREATE VIRTUAL TABLE words USING fts5(title, body, content='documents', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2');
`;

/**
 * Writes a whole index into a new file at `path`, and gives how many documents of each source the file then holds. The
 * file is the user's alone: memory notes may be private. SQLite's calls hold the thread, so nothing else of this
 * process runs until it is written.
 */
export function writeIndexFile(path: string, { documents, records }: Pick<ScreenedReads, 'documents' | 'records'>): (source: RecallSourceName) => number {
  closeSync(openSync(path, 'wx', 0o600));
  const { DatabaseSync } = loadSqlite();
  const database = new DatabaseSync(path);
  try {
    // A build that dies leaves a file no pointer names, so nothing has to be rolled back from a journal on disk.
    database.exec('PRAGMA journal_mode = MEMORY');
    database.exec('BEGIN');
    database.exec(SCHEMA);
    const addDocument = database.prepare('INSERT OR IGNORE INTO documents (source, path, size, changed_at, at, outside, title, body, record, kind, model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const { source, path: from, size, changedAt, at, outside, title, body, record } of documents) {
      addDocument.run(source, from, size, changedAt, at, outside ? 1 : 0, title, body, record?.id ?? null, record?.kind ?? null, record?.model ?? null);
    }
    const addRecord = database.prepare('INSERT OR IGNORE INTO records (id, path, supersedes) VALUES (?, ?, ?)');
    for (const { id, path: from, supersedes } of records) {
      addRecord.run(id, from, supersedes.join(' '));
    }
    database.exec("INSERT INTO words (words) VALUES ('rebuild')");
    database.exec("INSERT INTO words (words) VALUES ('optimize')");
    database.exec(`PRAGMA user_version = ${RECALL_FORMAT}`);
    database.exec('COMMIT');
    const held = new Map(database.prepare('SELECT source, count(*) AS held FROM documents GROUP BY source').all().map((row) => [row['source'], Number(row['held'])]));
    return (source) => held.get(source) ?? 0;
  } finally {
    database.close();
  }
}

import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isRecord } from '../core/guards.ts';
import { parseObject } from '../core/jsonl.ts';
import type { NoticeKind } from './kind.ts';

/**
 * The notice table (#2473 slice 1): one row for each message a chat connector took, ids only from its first version,
 * keyed by the sending session's id, kept 30 days. Slice 3 reads it to route a reply to the session whose notice it
 * answers; slice 1 writes it, so every notice already sent is there when replies come.
 */

export const NOTICE_TABLE_KEEP_DAYS = 30;
const DAY_MS = 86_400_000;
/** How long past the keep the oldest row may stay before a write rewrites the table: about once a day, not each write. */
const SLACK_DAYS = 1;

export interface NoticeRow {
  /** ISO UTC. */
  readonly at: string;
  /** The sending session's id: a reply to one of its notices goes to it. */
  readonly session: string;
  readonly team: string;
  /** `N42`. */
  readonly notice: string;
  readonly kind: NoticeKind;
  readonly task?: string;
  readonly connector: string;
  /** The app's ids of the messages the notice went out in: a reply quotes one of them. */
  readonly messages: readonly string[];
}

export function noticeTablePath(dir: string): string {
  return join(dir, 'notices.jsonl');
}

function atOf(line: string): number | undefined {
  const record = parseObject(line.trim());
  const at = isRecord(record) && typeof record['at'] === 'string' ? Date.parse(record['at']) : Number.NaN;
  return Number.isNaN(at) ? undefined : at;
}

/**
 * Appends `rows`; when the oldest row is past the keep and its slack, rewrites the table with the rows of the last 30
 * days. The caller holds the outbox lock, so no other writer is between the read and the rewrite.
 */
export async function appendNoticeRows(files: Files, dir: string, rows: readonly NoticeRow[], now: number): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  const path = noticeTablePath(dir);
  const text = rows.map((row) => `${JSON.stringify(row)}\n`).join('');
  const existing = (await files.read(path)) ?? '';
  const firstLine = existing.split('\n').find((line) => line.trim() !== '');
  const oldest = firstLine === undefined ? undefined : atOf(firstLine);
  if (oldest !== undefined && oldest < now - (NOTICE_TABLE_KEEP_DAYS + SLACK_DAYS) * DAY_MS) {
    const cutoff = now - NOTICE_TABLE_KEEP_DAYS * DAY_MS;
    const kept = existing.split('\n').filter((line) => {
      const at = line.trim() === '' ? undefined : atOf(line);
      return at !== undefined && at >= cutoff;
    });
    await files.write(path, `${kept.map((line) => `${line}\n`).join('')}${text}`);
    return;
  }
  await files.append(path, text);
}

/** Every row of the table that parses, oldest first. */
export async function readNoticeRows(files: Files, dir: string): Promise<NoticeRow[]> {
  const text = (await files.read(noticeTablePath(dir))) ?? '';
  return text
    .split('\n')
    .map((line) => (line.trim() === '' ? undefined : parseObject(line.trim())))
    .filter((record): record is NonNullable<typeof record> => isRecord(record) && typeof record['notice'] === 'string' && typeof record['session'] === 'string')
    .map((record) => record as unknown as NoticeRow);
}

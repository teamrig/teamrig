import { createHmac } from 'node:crypto';
import type { Files } from '../core/files.ts';
import type { DescriptionCut } from '../register/description-cut.ts';
import { mintRandom, type Mint } from './credentials.ts';
import type { ServeRecordStore } from './record.ts';

/** What a mint gives: 32 random bytes, base64url. */
const TEXT_KEY = /^[A-Za-z0-9_-]{43}$/u;

/** Names what the keyed value is of, so no other value made with the same key can equal it. */
const DESCRIPTION_CUT_LABEL = 'teamrig/description-cut/1';

/** How many hex digits of the HMAC are served: enough to tell two texts apart, as a revision's. */
const SERVED_DIGITS = 16;

/** The text of `<kit home>/serve-text.key` (T8426): the key alone, on one line. */
export function textKeyFileText(key: string): string {
  return `${key}\n`;
}

/** The key the file's text holds; undefined for a torn or hand-edited file. */
export function parseTextKeyFile(text: string): string | undefined {
  const key = text.trimEnd();
  return TEXT_KEY.test(key) ? key : undefined;
}

/**
 * Writes a new text key user-only unless the file holds one already, so the values served outlive a restart. Two
 * starts at once may each write one: the last stays, and every reader takes the key from the file at each answer.
 */
export async function keepTextKey(store: ServeRecordStore, mint: Mint): Promise<void> {
  const text = await store.read();
  if (text === undefined || parseTextKeyFile(text) === undefined) {
    await store.writePrivate(textKeyFileText(mint()));
  }
}

/**
 * The key to serve an answer with: the file's, or a fresh one for this answer alone when the file is missing, torn or
 * not this process's to read, as in a host's sandbox that denies the secret paths. A reader writes no file, and
 * neither fails nor serves the register's own hash for want of the key.
 */
export async function textKeyAt(files: Pick<Files, 'read'>, path: string, mint: Mint = mintRandom): Promise<string> {
  let text: string | undefined;
  try {
    text = await files.read(path);
  } catch {
    text = undefined;
  }
  return (text === undefined ? undefined : parseTextKeyFile(text)) ?? mint();
}

/** The key file's stamp, part of a document's revision; null when it is missing or not this process's to look at. */
export async function textKeyStamp(files: Pick<Files, 'stamp'>, path: string): Promise<string | null> {
  try {
    return (await files.stamp(path)) ?? null;
  } catch {
    return null;
  }
}

/**
 * What `descriptionCut.hash` serves for a task: HMAC-SHA-256 of the register's mark under the text key, bound to the
 * team and the task. The mark is a plain 32-bit hash of the text, which a reader could test guesses against.
 */
export function servedCutHash(key: string, team: string, id: string, cut: DescriptionCut): string {
  const message = JSON.stringify([DESCRIPTION_CUT_LABEL, team, 'task', id, cut.chars, cut.hash]);
  return createHmac('sha256', key).update(message).digest('hex').slice(0, SERVED_DIGITS);
}

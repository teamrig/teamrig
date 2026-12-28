import { createHash } from 'node:crypto';

/** A text's sha256 in hex, so a record tells an edit apart without keeping words someone else wrote. */
export function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

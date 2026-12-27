import { createHash } from 'node:crypto';

/** Hashed in with the account, so the key matches no plain hash of the same name or folder made elsewhere. */
const KEY_SCOPE = 'teamrig-week-account';

/** Hex characters of the hash a key keeps: enough that two accounts of one kit home never meet. */
const KEY_LENGTH = 16;

/**
 * The opaque key of an AI account, the one place it is made: whatever stores or serves an account's key calls this, so
 * two keys compare. `account` is what tells the account apart as `accountsOf` (budget/account.ts) resolves it, a
 * `budget.account` name or a login folder; a login folder hashed before it is resolved to its team's named account
 * gives another key. It hides the name and the path from a reader and is no secret: who guesses the name can hash it.
 */
export function accountKeyOf(account: string): string {
  return createHash('sha256').update(`${KEY_SCOPE}\0${account}`).digest('hex').slice(0, KEY_LENGTH);
}

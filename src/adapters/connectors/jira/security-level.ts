import { isRecord, recordField } from '../../../plugin-api/index.ts';
import { jqlString } from './scope.ts';

/**
 * Whether a Jira issue is limited to some people by a security level. The import reads no such issue, so each read
 * that takes an issue's text asks for its level beside it (tracker.ts). Pure: the tracker sends the requests.
 */

/** The field an issue's security level is read from. */
export const LEVEL_FIELD = 'security';

/**
 * What an answer says of an issue's level: `open` for none, `restricted` for one, `unsaid` when the answer leaves
 * the field out. Some sites leave it out of every issue, so `unsaid` is neither of the two and is settled by a search
 * (`openAmongJql`).
 */
export type LevelAnswer = 'open' | 'restricted' | 'unsaid';

/** What `value`, an issue as Jira answers it, says of its level. Only a null is none: any other value is a level. */
export function levelOf(value: unknown): LevelAnswer {
  const fields = isRecord(value) ? recordField(value, 'fields') : undefined;
  if (fields === undefined || !Object.hasOwn(fields, LEVEL_FIELD)) {
    return 'unsaid';
  }
  return fields[LEVEL_FIELD] === null ? 'open' : 'restricted';
}

/** The JQL that finds the issues of `keys` that have no level: one it does not give back is not known to be open. */
export function openAmongJql(keys: readonly string[]): string {
  return `key in (${keys.map((key) => jqlString(key) ?? '""').join(', ')}) AND level is EMPTY`;
}

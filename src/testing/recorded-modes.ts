import { readFileSync } from 'node:fs';
import { errorMessage, isRecord, recordField, stringField, type JsonRecord } from '../core/guards.ts';
import { withStrings, type FolderNames } from './folder-names.ts';
import type { RecordedHost } from './recorded.ts';

/** The fixture file beside a host's recorded session that holds one tool-call input per permission mode. */
export const MODES_FILE = 'modes.json';

/** One hook input per permission mode the host was launched in, its placeholders filled with the reader's folders. */
export interface ModeRecordings {
  /** The host version that was recorded. */
  readonly version: string;
  /** The first tool-call input of each session, by the mode word the session was launched with, not the one it reports. */
  readonly inputs: Readonly<Record<string, JsonRecord>>;
}

/** The mode recordings `text`, a `modes.json`, holds; throws when it is not the JSON its name promises. */
export function modeRecordingsOf(text: string, names: FolderNames): ModeRecordings {
  let facts: unknown;
  try {
    facts = JSON.parse(text);
  } catch (error) {
    throw new Error(`${MODES_FILE} is not JSON: ${errorMessage(error)}`);
  }
  const version = isRecord(facts) ? stringField(facts, 'version') : undefined;
  const inputs = isRecord(facts) ? recordField(facts, 'inputs') : undefined;
  if (version === undefined || inputs === undefined) {
    throw new Error(`${MODES_FILE} needs a text "version" and an object "inputs"`);
  }
  return {
    version,
    inputs: Object.fromEntries(
      Object.entries(inputs).map(([launched, input]): [string, JsonRecord] => {
        const filled = withStrings(input, (part) => names.filled(part));
        if (!isRecord(filled)) {
          throw new Error(`${MODES_FILE} gives ${launched} no hook input`);
        }
        return [launched, filled];
      }),
    ),
  };
}

/** The committed mode recordings of `host`, with the folders of `names`. */
export function loadModeRecordings(host: RecordedHost, names: FolderNames): ModeRecordings {
  return modeRecordingsOf(readFileSync(new URL(`./recorded/${host}/${MODES_FILE}`, import.meta.url), 'utf8'), names);
}

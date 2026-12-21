import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isStringArray } from '../core/guards.ts';
import { hostSessionOf } from '../core/host-session.ts';
import { parseObject, toJsonlLine, VERSION_FIELD } from '../core/jsonl.ts';

/**
 * The format of the notice files this code writes: 2 names the tab `hostSession` (T6416, src/core/host-session.ts).
 * Every teamrig since T4762 reads it; a file in a format this code does not read reads as none told.
 */
export const MODEL_NOTICES_FORMAT = 2;
/** The format older teamrig wrote, naming the tab `claude`: still read. */
const MODEL_NOTICES_CLAUDE_FORMAT = 1;

/** At most this many notices are remembered per host session; the oldest go first. */
export const MAX_TOLD = 20;

/** The model notices a team session was shown in one host session, so each shows once. */
export interface ToldNotices {
  /** The host session id; a new one (a /clear, a new start) starts the list over. */
  readonly hostSession: string;
  /** The notices' keys, oldest first. */
  readonly told: readonly string[];
}

/** A notice file's content; undefined when it is damaged or from a format this code does not read. */
export function parseToldNotices(text: string): ToldNotices | undefined {
  const record = parseObject(text.trim());
  if (record === undefined) {
    return undefined;
  }
  const format = record[VERSION_FIELD];
  if (format !== MODEL_NOTICES_FORMAT && format !== MODEL_NOTICES_CLAUDE_FORMAT) {
    return undefined;
  }
  const hostSession = hostSessionOf(record, 'claude');
  const told = record['told'];
  return hostSession === undefined || !isStringArray(told) ? undefined : { hostSession, told };
}

export function formatToldNotices(notices: ToldNotices): string {
  return toJsonlLine({ [VERSION_FIELD]: MODEL_NOTICES_FORMAT, hostSession: notices.hostSession, told: [...notices.told] });
}

/**
 * Which model notices each team session was already shown, one small file per session (`<id>.json`),
 * written only by that session's own Stop hook. Ids are session ids, checked by the roster, so they
 * are safe in a path.
 */
export class ModelNoticeStore {
  private readonly files: Files;
  private readonly folder: string;

  constructor(files: Files, folder: string) {
    this.files = files;
    this.folder = folder;
  }

  /** The keys shown to the session in this host session; none for another host session or a damaged file. */
  async told(id: string, hostSession: string): Promise<readonly string[]> {
    const text = await this.files.read(this.pathOf(id));
    const notices = text === undefined ? undefined : parseToldNotices(text);
    return notices === undefined || notices.hostSession !== hostSession ? [] : notices.told;
  }

  /** Adds `keys` to what this host session was told, keeping the newest `MAX_TOLD`. */
  async remember(id: string, hostSession: string, keys: readonly string[]): Promise<void> {
    const told = [...(await this.told(id, hostSession)), ...keys];
    await this.files.write(this.pathOf(id), formatToldNotices({ hostSession, told: told.slice(-MAX_TOLD) }));
  }

  private pathOf(id: string): string {
    return join(this.folder, `${id}.json`);
  }
}

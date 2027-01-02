import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isHostSessionId } from '../core/host-session.ts';
import { formatEntry, parseEntry, type RestoreEntry } from './entry.ts';

const SUFFIX = '.json';

/**
 * The restore's sessions folder, under the kit home and not a team's: it follows every Claude Code session on
 * the machine, in a team or not, since a reboot ends them all.
 */
export function restoreSessionsDir(kitHome: string): string {
  return join(kitHome, 'restore', 'sessions');
}

/** The restore's log, beside its sessions folder: what each check, run and login change decided, for the morning after. */
export function restoreLogPath(kitHome: string): string {
  return join(kitHome, 'restore', 'restore.log');
}

/**
 * The file named for a session in a folder of the restore (`<session id>.json`). Only a real session id names a
 * file; any other is refused, so no id from a payload reaches a path.
 */
export function sessionFileIn(dir: string, hostSession: string): string {
  if (!isHostSessionId(hostSession)) {
    throw new Error(`${JSON.stringify(hostSession)} is not a host session id`);
  }
  return join(dir, `${hostSession}${SUFFIX}`);
}

/** The session id a file of a restore folder is named for; undefined for a file of another name. */
export function sessionOfFile(name: string): string | undefined {
  const id = name.endsWith(SUFFIX) ? name.slice(0, -SUFFIX.length) : '';
  return isHostSessionId(id) ? id : undefined;
}

/**
 * One entry file per Claude Code session (`<session id>.json`), each replaced whole (`Files.write` is
 * atomic), so a reader never sees half an entry. Only a real session id names a file; any other is
 * refused, so no id from a payload reaches a path.
 */
export class RestoreRegistry {
  private readonly files: Files;
  readonly dir: string;

  constructor(files: Files, dir: string) {
    this.files = files;
    this.dir = dir;
  }

  /** The file a session's entry is kept in. */
  pathOf(hostSession: string): string {
    return sessionFileIn(this.dir, hostSession);
  }

  /** A session's entry; undefined when there is none or it is damaged. */
  async read(hostSession: string): Promise<RestoreEntry | undefined> {
    const text = await this.files.read(this.pathOf(hostSession));
    return text === undefined ? undefined : parseEntry(text);
  }

  async write(entry: RestoreEntry): Promise<void> {
    await this.files.write(this.pathOf(entry.hostSession), formatEntry(entry));
  }

  async remove(hostSession: string): Promise<void> {
    await this.files.remove(this.pathOf(hostSession));
  }

  /** `write` for a hook's run, which a later event of the session may have overtaken (`Files.writeWhile`); true when it wrote. */
  writeWhile(entry: RestoreEntry, may: () => boolean): Promise<boolean> {
    return this.files.writeWhile(this.pathOf(entry.hostSession), formatEntry(entry), may);
  }

  /** `remove` while `may` says yes, as in `writeWhile`; true when this call removed the entry. */
  removeWhile(hostSession: string, may: () => boolean): Promise<boolean> {
    return this.files.removeWhile(this.pathOf(hostSession), may);
  }

  /** Every readable entry, oldest first; a damaged file or one of another name is skipped. */
  async list(): Promise<readonly RestoreEntry[]> {
    const names = await this.files.list(this.dir);
    const entries: RestoreEntry[] = [];
    for (const name of names) {
      const id = sessionOfFile(name);
      const entry = id === undefined ? undefined : await this.read(id);
      if (entry !== undefined && entry.hostSession === id) {
        entries.push(entry);
      }
    }
    return entries.sort((a, b) => a.createdAt - b.createdAt);
  }
}

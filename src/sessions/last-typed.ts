import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { formatLastTyped, LAST_TYPED_FILE, parseLastTyped, type LastTyped } from './last-typed-format.ts';

/** The host's last-typed file, under the teamrig home: one for every team, as a UI follows the person across them. */
export function lastTypedPath(kitHome: string): string {
  return join(kitHome, LAST_TYPED_FILE);
}

/**
 * Where the person last typed, kept for a UI to follow (T5101): the prompt hook writes it for each prompt the person
 * sent, never for one teamrig submitted to wake a tab, so a wake never pulls the view away from where the person
 * works. One small file replaced whole, atomically, so a reader never sees half a record; the last write wins.
 */
export class LastTypedStore {
  private readonly files: Files;
  private readonly path: string;

  constructor(files: Files, kitHome: string) {
    this.files = files;
    this.path = lastTypedPath(kitHome);
  }

  async read(): Promise<LastTyped | undefined> {
    const text = await this.files.read(this.path);
    return text === undefined ? undefined : parseLastTyped(text);
  }

  async write(typed: LastTyped): Promise<void> {
    await this.files.write(this.path, formatLastTyped(typed));
  }
}

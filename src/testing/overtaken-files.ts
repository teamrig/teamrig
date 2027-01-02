import type { Files } from '../core/files.ts';
import { normalisePath } from './memory-files.ts';
import { RecordingFiles } from './recording-files.ts';

/**
 * `Files` in which a later event overtakes the run that reads `path`: `later` runs right after the run's first read of
 * it, so what the run goes on to write rests on a file changed since. `written` names what the run itself changed.
 */
export class OvertakenFiles extends RecordingFiles {
  private readonly path: string;
  private later: (() => Promise<void>) | undefined;

  constructor(inner: Files, path: string, later: () => Promise<void>) {
    super(inner);
    this.path = normalisePath(path);
    this.later = later;
  }

  /** Whether the later event ran: a run that never read the file proves nothing. */
  get overtaken(): boolean {
    return this.later === undefined;
  }

  override async read(path: string): Promise<string | undefined> {
    const text = await super.read(path);
    const { later } = this;
    if (later !== undefined && normalisePath(path) === this.path) {
      this.later = undefined;
      await later();
    }
    return text;
  }
}

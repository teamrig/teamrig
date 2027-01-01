import { privateFolderReport, type PrivateFolder, type PrivateFolderOutcome, type PrivateFolderReport } from '../core/private-folder.ts';

/** What the fake answers for a path: the outcome a real POSIX folder would give. */
export type PrivateFolderAnswer = (path: string) => PrivateFolderOutcome;

/**
 * A private-folder port that records each path it was asked to make private and answers as told, touching no disk.
 * `onEnsure` runs at each call, so a spec can see what else had happened by then (say, whether a log was written yet).
 */
export class RecordingPrivateFolder implements PrivateFolder {
  readonly ensured: string[] = [];
  private readonly answer: PrivateFolderAnswer;
  private readonly onEnsure: ((path: string) => Promise<void>) | undefined;

  constructor(answer: PrivateFolderAnswer, onEnsure?: (path: string) => Promise<void>) {
    this.answer = answer;
    this.onEnsure = onEnsure;
  }

  async ensure(path: string): Promise<PrivateFolderReport> {
    this.ensured.push(path);
    await this.onEnsure?.(path);
    return privateFolderReport(this.answer(path));
  }
}

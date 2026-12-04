import type { FolderRun, FolderRunner, FolderRunResult } from '../overlay/folder-runner.ts';

/** What a fake folder run answers: its result, or an error as a program that cannot start rejects. */
export type FolderAnswer = (run: FolderRun) => FolderRunResult | Error | Promise<FolderRunResult | Error>;

/** A run that exits 0 and prints nothing. */
export const FOLDER_RUN_OK: FolderRunResult = { end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' };

/** A `FolderRunner` that records each run and answers with `answer`; by default no program can start. */
export class FakeFolderRunner {
  readonly runs: FolderRun[] = [];
  private readonly answer: FolderAnswer;

  constructor(answer: FolderAnswer = () => new Error('spawn ENOENT: no program starts here')) {
    this.answer = answer;
  }

  readonly run: FolderRunner = async (run) => {
    this.runs.push(run);
    const result = await this.answer(run);
    if (result instanceof Error) {
      throw result;
    }
    return result;
  };
}

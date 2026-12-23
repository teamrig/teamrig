import { win32 } from 'node:path';
import type { ProgramFile, ProgramProbe } from '../exec/program-file.ts';
import { execRequest, PROGRAM_SHA } from './exec-request.ts';

function keyOf(path: string): string {
  return win32.normalize(path).toLowerCase();
}

/** Program files a test sets, by Windows path in any case and either slash; by default only the fixture request's node. */
export class FakeProgramProbe implements ProgramProbe {
  private readonly files = new Map<string, ProgramFile>();

  constructor() {
    const { program } = execRequest();
    this.hold(program, { path: program, sha256: PROGRAM_SHA });
  }

  /** Makes `path` lead to `file` from now on. */
  hold(path: string, file: ProgramFile): void {
    this.files.set(keyOf(path), file);
  }

  /** Makes `path` a file that is missing or cannot be read. */
  drop(path: string): void {
    this.files.delete(keyOf(path));
  }

  async read(path: string): Promise<ProgramFile | undefined> {
    return this.files.get(keyOf(path));
  }
}

import { createHash } from 'node:crypto';
import type { FileBytes } from '../core/file-bytes.ts';
import type { Files } from '../core/files.ts';
import type { Mutex } from '../core/lock.ts';
import { DELEGATION_FORMAT, foldDelegations, markChanged, type DelegationFold, type DelegationRecord, type DelegationRules } from './log.ts';

/** The files and lock the delegations log is read and written through. */
export interface DelegationPorts {
  readonly files: Files;
  /** The conditions docs, hashed as bytes so a line ending changed by an editor counts as a change. */
  readonly fileBytes: FileBytes;
  readonly mutex: Mutex;
}

/** The sha256 of a file's bytes now, in lowercase hex; null when there is no file. */
export async function sha256Of(fileBytes: FileBytes, path: string): Promise<string | null> {
  const bytes = await fileBytes.read(path);
  return bytes === undefined ? null : createHash('sha256').update(bytes).digest('hex');
}

/** The team's delegations log (`state/delegations.jsonl`). */
export class DelegationLog {
  readonly path: string;
  private readonly ports: DelegationPorts;

  constructor(ports: DelegationPorts, path: string) {
    this.ports = ports;
    this.path = path;
  }

  /** The log folded at `now`, with each active grant whose conditions doc moved marked changed. */
  async read(rules: DelegationRules, now: Date): Promise<DelegationFold> {
    const fold = foldDelegations((await this.ports.files.read(this.path)) ?? '', rules, now);
    const hashes = new Map<string, string | null>();
    for (const entry of fold.classes) {
      if (entry.status === 'active' && !hashes.has(entry.grant.conditions)) {
        hashes.set(entry.grant.conditions, await sha256Of(this.ports.fileBytes, entry.grant.conditions));
      }
    }
    return markChanged(fold, hashes);
  }

  /**
   * Appends a record under the log's lock once `check` passes on the log as it is then, so two writers never both
   * pass on a log the other is changing. One whole line in one append; a last line written by hand without its
   * newline gets one first, so the two records never run together.
   */
  async append(record: DelegationRecord, check: (current: string) => void): Promise<void> {
    await this.ports.mutex.run(async () => {
      const current = (await this.ports.files.read(this.path)) ?? '';
      check(current);
      const separator = current === '' || current.endsWith('\n') ? '' : '\n';
      await this.ports.files.append(this.path, `${separator}${JSON.stringify({ v: DELEGATION_FORMAT, ...record })}\n`);
    });
  }
}

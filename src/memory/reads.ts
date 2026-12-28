import { findLineAtOrAfter, readLines } from '../budget/cursor.ts';
import type { TranscriptSource } from '../budget/discover.ts';
import { transcriptLineOf } from '../budget/line.ts';
import { kindOf } from '../budget/patterns.ts';
import { pathKey } from '../core/paths.ts';
import type { SessionTranscripts, ToolCallShape, TranscriptReader } from '../ports/host/index.ts';
import { posix, win32 } from 'node:path';

/** The most transcript bytes one audit reads; the window's older lines past it go uncounted, and the report says so. */
export const MEMORY_SCAN_MAX_BYTES = 256 * 1024 * 1024;
/** One read's size, which bounds the memory a scan holds at once. */
export const MEMORY_SCAN_CHUNK_BYTES = 16 * 1024 * 1024;

export interface MemoryReadDeps {
  readonly source: TranscriptSource;
  readonly reader: TranscriptReader;
  /** How the host shapes a tool call, so a read counts by what the call is for, whatever the host names it. */
  readonly toolCall: ToolCallShape;
  readonly sessions: SessionTranscripts;
}

export interface MemoryReadScan {
  /** The memory folder whose files' reads are counted. */
  readonly folder: string;
  /** The names of its files: only a read of one of them counts. */
  readonly files: readonly string[];
  /** Epoch ms the window starts at. */
  readonly since: number;
  readonly maxBytes: number;
  readonly platform: NodeJS.Platform;
}

export interface MemoryReads {
  /** Read calls per file name of the folder; a file never read is absent. */
  readonly counts: ReadonlyMap<string, number>;
  readonly bytesRead: number;
  /** The byte limit stopped the scan before every transcript was read to its end, so some reads went uncounted. */
  readonly capped: boolean;
}

/**
 * Counts the read calls on each file of a memory folder in every transcript written since `since`, its helpers'
 * included. Only a read tool's own path counts: a write or edit is no read, and neither is a shell line naming the
 * file. A line the reader cannot parse is skipped, never trusted (each field is type-guarded by the reader).
 */
export async function countMemoryReads(deps: MemoryReadDeps, scan: MemoryReadScan): Promise<MemoryReads> {
  const join = (scan.platform === 'win32' ? win32 : posix).join;
  const byKey = new Map(scan.files.map((name) => [pathKey(join(scan.folder, name), scan.platform), name]));
  const counts = new Map<string, number>();
  let budget = scan.maxBytes;
  let bytesRead = 0;
  let capped = false;
  const paths = (await deps.sessions.sessionsSince(scan.since)).flatMap((session) => [...session.main, ...session.subagents]);
  for (const path of paths) {
    const size = await deps.source.size(path);
    if (size === undefined) {
      continue;
    }
    let offset = await findLineAtOrAfter(deps.source, path, size, scan.since);
    while (offset < size && budget > 0) {
      const batch = await readLines(deps.source, path, offset, size, Math.min(MEMORY_SCAN_CHUNK_BYTES, budget));
      if (batch.end === offset) {
        break;
      }
      budget -= batch.bytes;
      bytesRead += batch.bytes;
      for (const raw of batch.lines) {
        const line = transcriptLineOf(deps.reader, raw, deps.toolCall);
        if (line?.kind !== 'call' || (line.at !== undefined && line.at < scan.since)) {
          continue;
        }
        for (const tool of line.tools) {
          const name = tool.path === undefined || kindOf(tool) !== 'read' ? undefined : byKey.get(pathKey(tool.path, scan.platform));
          if (name !== undefined) {
            counts.set(name, (counts.get(name) ?? 0) + 1);
          }
        }
      }
      offset = batch.end;
    }
    capped ||= offset < size && budget <= 0;
  }
  return { counts, bytesRead, capped };
}


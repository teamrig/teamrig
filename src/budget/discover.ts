import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode } from '../core/guards.ts';
import { nodeTranscriptBytes, type TranscriptBytes } from './cursor.ts';
import type { FolderEntry, TranscriptFolders } from '../ports/host/index.ts';

/** Everything `teamrig budget` reads of Claude Code's transcripts: their folders and their bytes. */
export interface TranscriptSource extends TranscriptBytes, TranscriptFolders {}

/** What the folder lister learns of one path. */
export interface PathStats {
  isDirectory(): boolean;
  isFile(): boolean;
  mtimeMs: number;
}

/** The file calls the folder lister makes, so each of its error paths can be tested. */
export interface FolderFileCalls {
  readdir(dir: string): Promise<string[]>;
  stat(path: string): Promise<PathStats>;
}

/** A missing path, or one below a file, holds nothing; any other error is real and goes up. */
function isGone(error: unknown): boolean {
  return errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR';
}

/** The transcript folders read through `fs`. An entry removed while it is listed is left out. */
export function transcriptFoldersOn(fs: FolderFileCalls): TranscriptFolders {
  return {
    async entries(dir) {
      let names: string[];
      try {
        names = await fs.readdir(dir);
      } catch (error) {
        if (isGone(error)) {
          return [];
        }
        throw error;
      }
      const entries: FolderEntry[] = [];
      for (const name of names) {
        try {
          const stats = await fs.stat(join(dir, name));
          entries.push({ name, folder: stats.isDirectory(), changedAt: stats.mtimeMs });
        } catch (error) {
          if (errorCode(error) !== 'ENOENT') {
            throw error;
          }
        }
      }
      return entries;
    },
    async changedAt(path) {
      try {
        const stats = await fs.stat(path);
        return stats.isFile() ? stats.mtimeMs : undefined;
      } catch (error) {
        if (isGone(error)) {
          return undefined;
        }
        throw error;
      }
    },
  };
}

/** The real filesystem. */
export const nodeTranscriptFolders: TranscriptFolders = transcriptFoldersOn({ readdir: (dir) => readdir(dir), stat });

export const nodeTranscriptSource: TranscriptSource = { ...nodeTranscriptBytes, ...nodeTranscriptFolders };

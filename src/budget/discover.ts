import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode } from '../core/guards.ts';
import { nodeTranscriptBytes, type TranscriptBytes } from './cursor.ts';
import type { FolderEntry, TranscriptFolders } from '../ports/host/index.ts';

/** Everything `teamrig budget` reads of Claude Code's transcripts: their folders and their bytes. */
export interface TranscriptSource extends TranscriptBytes, TranscriptFolders {}

/** The real filesystem. An entry removed while it is listed is left out. */
export const nodeTranscriptFolders: TranscriptFolders = {
  async entries(dir) {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') {
        return [];
      }
      throw error;
    }
    const entries: FolderEntry[] = [];
    for (const name of names) {
      try {
        const stats = await stat(join(dir, name));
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
      const stats = await stat(path);
      return stats.isFile() ? stats.mtimeMs : undefined;
    } catch (error) {
      if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') {
        return undefined;
      }
      throw error;
    }
  },
};

export const nodeTranscriptSource: TranscriptSource = { ...nodeTranscriptBytes, ...nodeTranscriptFolders };

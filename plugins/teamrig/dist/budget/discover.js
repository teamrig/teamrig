import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode } from "../core/guards.js";
import { nodeTranscriptBytes } from "./cursor.js";
/** A missing path, or one below a file, holds nothing; any other error is real and goes up. */
function isGone(error) {
    return errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR';
}
/** The transcript folders read through `fs`. An entry removed while it is listed is left out. */
export function transcriptFoldersOn(fs) {
    return {
        async entries(dir) {
            let names;
            try {
                names = await fs.readdir(dir);
            }
            catch (error) {
                if (isGone(error)) {
                    return [];
                }
                throw error;
            }
            const entries = [];
            for (const name of names) {
                try {
                    const stats = await fs.stat(join(dir, name));
                    entries.push({ name, folder: stats.isDirectory(), changedAt: stats.mtimeMs });
                }
                catch (error) {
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
            }
            catch (error) {
                if (isGone(error)) {
                    return undefined;
                }
                throw error;
            }
        },
    };
}
/** The real filesystem. */
export const nodeTranscriptFolders = transcriptFoldersOn({ readdir: (dir) => readdir(dir), stat });
export const nodeTranscriptSource = { ...nodeTranscriptBytes, ...nodeTranscriptFolders };

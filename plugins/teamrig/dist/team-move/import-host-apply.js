import { dirname } from 'node:path';
import { sha256Of } from "../setup/backup.js";
import { linkAbove, linkOnPath } from "./import-apply.js";
/** Writes one host file: undefined when it holds the planned text, else why not. */
async function writeHostFile(files, file) {
    const folder = dirname(file.target);
    const linkedBefore = await linkAbove(files, file.folder, folder);
    if (linkedBefore !== undefined) {
        return `${linkedBefore} is a link, so ${file.target} may land outside ${file.folder}`;
    }
    await files.makeFolder(folder);
    // Checked again once made: a link planted between the two checks is refused before the file is written.
    const linked = await linkOnPath(files, file.folder, folder);
    if (linked !== undefined) {
        return `${linked} is a link or is missing, so ${file.target} may land outside ${file.folder}`;
    }
    if (!(await files.createExclusive(file.target, file.text))) {
        return `${file.target} appeared since the dry run; the import never overwrites a file of ${file.host}`;
    }
    const text = await files.read(file.target);
    if (text === undefined || sha256Of(Buffer.from(text, 'utf8')) !== file.sha256) {
        return `${file.target} changed while the import wrote it`;
    }
    return undefined;
}
/** Writes each host file in the plan's order, stopping at the first that cannot go in as planned. */
export async function applyHostImport(files, planned) {
    const written = [];
    for (const file of planned) {
        const problem = await writeHostFile(files, file);
        if (problem !== undefined) {
            return { kind: 'stopped', reason: problem, written };
        }
        written.push(file);
    }
    return { kind: 'written', files: written };
}

import { isUnsupported } from "../ports/host/index.js";
/**
 * Each shipped AI CLI's name for a folder of its own after a path (its move files port's `folderName`, T6897), by the
 * host's id: a team move rewrites that name as it rewrites the path. Every shipped host is asked, not only the ones the
 * moved teams run on, since a file may name a folder of any AI CLI on the machine; a host whose move files port is
 * unsupported, or that names no folder after a path, is left out.
 */
export function hostFolderNamings(runtime) {
    const namings = new Map();
    for (const [host, shipped] of Object.entries(runtime.shippedHosts)) {
        const moveFiles = shipped.ports({ env: runtime.env, platform: runtime.platform }).moveFiles;
        if (!isUnsupported(moveFiles) && moveFiles.folderName !== undefined) {
            namings.set(host, moveFiles.folderName);
        }
    }
    return namings;
}

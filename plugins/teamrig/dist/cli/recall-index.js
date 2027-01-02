import { SecretShapes } from "../core/secret-shapes.js";
import { isUnsupported } from "../ports/host/index.js";
import { RECALL_BUILD_LOCK } from "../recall/fts-build.js";
import { FtsRecallIndex } from "../recall/fts-index.js";
import { buildLockPath } from "../recall/index-folder.js";
import { readSources } from "../recall/sources.js";
import { caseStoreOf } from "./case-draft.js";
import { fileLockOf } from "./file-locks.js";
import { hostPortsById } from "./host.js";
import { projectFolder } from "./kit.js";
/**
 * The recall index of `team`, wired to its sources: its case records, its tasks, its skills and what each AI CLI it
 * uses keeps for its project. Opening it reads nothing; who may use it is `recallAccessOf`'s to say, asked first.
 */
export function recallIndexOf(runtime, team) {
    const { config, paths, register } = team;
    return new FtsRecallIndex({
        files: runtime.files,
        folder: paths.recall,
        sources: async () => readSources({
            files: runtime.files,
            cases: caseStoreOf(runtime, team),
            paths,
            userHome: runtime.userHome,
            project: await projectFolder(runtime, config),
            hosts: hostFoldersOf(runtime, config.hosts),
            history: () => register.history(),
        }),
        secrets: new SecretShapes(config.register.secretPatterns),
        clock: runtime.clock,
        lock: fileLockOf(runtime, buildLockPath(paths.recall), RECALL_BUILD_LOCK),
        newId: () => runtime.newId(),
    });
}
/** Where each of `hosts` keeps its files; one whose folders teamrig does not know has nothing to read there. */
function hostFoldersOf(runtime, hosts) {
    return hosts.flatMap((id) => {
        const paths = hostPortsById(runtime, id)?.paths;
        return paths === undefined || isUnsupported(paths) ? [] : [paths];
    });
}

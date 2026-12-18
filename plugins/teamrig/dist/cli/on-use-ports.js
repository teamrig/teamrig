/** This platform's folder privacy judge, its module loaded at the first `judge` and reused after. */
export function folderPrivacyOnUse(deps) {
    let loaded;
    return {
        judge: async (path) => {
            loaded ??= import("../core/folder-privacy.js").then(({ FOLDER_PRIVACY_TIMEOUT_MS, nodeFolderPrivacy }) => nodeFolderPrivacy({ platform: deps.platform, files: deps.files, run: deps.runnerFor(FOLDER_PRIVACY_TIMEOUT_MS), systemRoot: deps.systemRoot }));
            return (await loaded).judge(path);
        },
    };
}
/** `teamrig serve`'s node ports, their modules loaded at the first call and the same ports given at every call after. */
export function servePortsOnUse(deps) {
    let loaded;
    return () => {
        loaded ??= Promise.all([import("../serve/node-ports.js"), import("../core/browser-opener.js")]).then(([{ nodeServePorts }, { BROWSER_OPEN_TIMEOUT_MS }]) => nodeServePorts({ files: deps.files, sleep: deps.sleep, programs: deps.runnerFor(BROWSER_OPEN_TIMEOUT_MS), platform: deps.platform }));
        return loaded;
    };
}

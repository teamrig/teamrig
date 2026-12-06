var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
// The overlay's two packages, loaded at run time from the folder they were installed in (T6118; the security read's
// third condition, docs/design/overlay.md): nothing else in teamrig imports node-pty or @xterm/headless, so teamrig runs where they are
// missing or fail to load, and the overlay falls back to the window then. Only the package's own load error is
// passed on: no program has run yet, so it can hold nothing an AI CLI printed.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodePtyModuleOf, nodePtyStarter } from "./node-pty.js";
import { xtermModuleOf, xtermScreens } from "./xterm-screen.js";
export const NODE_PTY = 'node-pty';
export const XTERM_HEADLESS = '@xterm/headless';
/**
 * Node's own load of the package in `folder`'s node_modules alone, as its package.json's main names its entry, then
 * imported. The package folder is resolved as a path, not by name: a name walks up every ancestor's node_modules and
 * NODE_PATH, so a package of that name anywhere above the install would load in place of the checked one. A path takes
 * main and not exports, which the pinned packages do not declare.
 */
export const importFromFolder = async (name, folder) => {
    const entry = createRequire(join(folder, 'package.json')).resolve(join(folder, 'node_modules', name));
    const loaded = await import(__rewriteRelativeImportExtension(pathToFileURL(entry).href));
    return loaded;
};
/** One package loaded and checked by `check`, else the line saying why not. */
async function loadOne(importer, name, folder, check) {
    let loaded;
    try {
        loaded = await importer(name, folder);
    }
    catch (error) {
        return `${name} did not load from ${folder}: ${error instanceof Error ? error.message : String(error)}`;
    }
    return check(loaded) ?? `${name} from ${folder} is not the package teamrig knows`;
}
/** Loads node-pty and @xterm/headless from `folder`, answering why not when either is missing or not as known. */
export async function loadOverlayPackages(folder, importer = importFromFolder) {
    const pty = await loadOne(importer, NODE_PTY, folder, nodePtyModuleOf);
    if (typeof pty === 'string')
        return { kind: 'missing', why: pty };
    const xterm = await loadOne(importer, XTERM_HEADLESS, folder, xtermModuleOf);
    if (typeof xterm === 'string')
        return { kind: 'missing', why: xterm };
    return { kind: 'loaded', packages: { pty: nodePtyStarter(pty), screens: xtermScreens(xterm) } };
}

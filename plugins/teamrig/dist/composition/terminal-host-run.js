import { basename, dirname, join } from 'node:path';
import { keptManifestPath } from "../adapters/terminals/protocol/bundle-stage.js";
import { bundleTransport } from "../adapters/terminals/protocol/bundle.js";
import { askCapabilities } from "../adapters/terminals/protocol/client.js";
import { pinnedTransport } from "../adapters/terminals/protocol/spawn.js";
/**
 * Where a pin's files are read. A rolled-back pin's folder holds newer files, so the copy staged for it is read in its
 * place, checked against the pin like any other: the manifest kept beside the copy, and the files in it.
 */
export function pinnedSource(dir, pin, read) {
    if (pin.staged !== true) {
        return { pin, read };
    }
    const folder = join(dir, pin.sha256);
    if ('path' in pin) {
        return { pin: { path: join(folder, basename(pin.path)), sha256: pin.sha256, args: pin.args }, read };
    }
    const kept = keptManifestPath(dir, pin.sha256);
    const manifest = basename(pin.manifest);
    // A manifest holds its own bytes' hash nowhere, so no file it lists has its name.
    return { pin, read: (_root, path, cap) => (path === manifest ? read(dirname(kept), basename(kept), cap) : read(folder, path, cap)) };
}
/** The transport to a pinned host; what it runs is the checked copy in `dir`. */
export function hostTransport(dir, pin, ports) {
    const source = pinnedSource(dir, pin, ports.read);
    if ('manifest' in source.pin) {
        return bundleTransport(source.pin, { read: source.read, stage: ports.stageBundle(dir), run: ports.run, env: ports.env, platform: ports.platform });
    }
    return pinnedTransport(source.pin, {
        read: async (path) => await ports.readFile(path),
        stage: ports.stageFile(dir),
        run: ports.run,
        env: ports.env,
    });
}
/** What a pinned host serves: it runs the pin's files once, for its capabilities, on the rules of any run. */
export function hostCapabilities(dir, pin, ports) {
    return askCapabilities(hostTransport(dir, pin, ports));
}

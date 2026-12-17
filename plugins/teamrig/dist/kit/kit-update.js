import { join } from 'node:path';
import { KIT_CLONES_FOLDER } from "../core/home.js";
import { compareVersions, parseVersion } from "../core/release-version.js";
import { checkAttestation } from "./kit-attestation.js";
import { channelReleaseOf, cloneRelease, KIT_CHANNELS, listChannel } from "./kit-release.js";
import { installKitVersion, readKitCurrent } from "./kit-versions.js";
/**
 * Installing a kit channel's newest release by its tag (T5784, T6180): find the release at the head of the channel's
 * branch, clone it by that tag, check the clone is the tag's commit and that the release workflow attested its
 * integrity list, then install it as `kit install` does. `teamrig kit update` runs it for the person, and
 * `teamrig kit auto-install` for a session start the person let install releases by itself.
 */
/** Where release `a` stands to `b`: negative before, zero the same, positive after; a version neither parses as is after. */
export function releaseOrder(a, b) {
    const wanted = parseVersion(a);
    const held = parseVersion(b);
    return wanted === undefined || held === undefined ? 1 : compareVersions(wanted, held);
}
/** Where a release installed from the channel came from, as the kit home's record names it. */
export function releaseSource(release) {
    return { kind: 'github-release', tag: release.tag, commit: release.commit };
}
/** The channel's newest release, and where it stands to the version current names. */
export async function findKitUpdate(ports, channel) {
    const branch = KIT_CHANNELS[channel];
    const listed = await listChannel(ports.git, branch);
    if (listed.kind === 'failed')
        return { kind: 'failed', why: listed.why };
    const found = channelReleaseOf(listed.text, branch);
    if (found.kind === 'none')
        return { kind: 'failed', why: `the ${channel} channel: ${found.why}` };
    const { release } = found;
    const current = (await readKitCurrent(ports.files, ports.kitHome))?.version;
    if (current === undefined)
        return { kind: 'newer', release, current };
    const order = releaseOrder(release.version, current);
    if (order < 0)
        return { kind: 'older', release, current };
    return order === 0 ? { kind: 'current', release, current } : { kind: 'newer', release, current };
}
/** The folder of the kit home's clones folder (`install/`, which the install guard keeps) a run clones into, removed before and after. */
export function kitUpdateCloneFolder(kitHome, pid) {
    return join(kitHome, KIT_CLONES_FOLDER, `kit-update-${pid}`);
}
/**
 * Clones `release` by its tag, checks its attestation unless the person skipped it, and installs it: current moves to
 * it unless a pin holds it. The clone is removed however it ends.
 */
export async function applyKitUpdate(ports, release) {
    const folder = kitUpdateCloneFolder(ports.kitHome, ports.pid);
    await ports.tree.removeFolder(folder);
    try {
        const clone = await cloneRelease(ports.git, release, folder);
        if (clone.kind === 'failed')
            return clone;
        let sha256;
        if (ports.attestation !== undefined) {
            const check = await checkAttestation({ ...ports.attestation, files: ports.files }, release, clone.pluginRoot);
            if (check.kind === 'failed')
                return check;
            sha256 = check.sha256;
        }
        const outcome = await installKitVersion({
            files: ports.files,
            tree: ports.tree,
            kitHome: ports.kitHome,
            from: clone.pluginRoot,
            version: release.version,
            source: releaseSource(release),
            lock: ports.lock,
        });
        return { kind: 'applied', sha256, outcome };
    }
    finally {
        await ports.tree.removeFolder(folder);
    }
}

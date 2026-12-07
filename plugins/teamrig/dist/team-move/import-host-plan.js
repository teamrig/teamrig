import { posix, win32 } from 'node:path';
import { bundleHostFilePath, bundleHostFolder, BUNDLE_HOSTS } from "./bundle-format.js";
import { isCarried } from "./export-plan.js";
import { resolvedTextEntry, unmappedRefusal } from "./import-plan.js";
/** What the place's folder is for, as a refusal names it. */
function forWhom(project) {
    return project === undefined ? 'the person' : `project ${project}`;
}
/** The key two targets share when one file system reads them as one file: same path but for case or Unicode form. */
function targetKey(target) {
    return target.normalize('NFC').toLowerCase();
}
/** Each host file's target here, with its text resolved; refusals for every host file that cannot go in as planned. */
export function planHostImport(input) {
    const rules = input.platform === 'win32' ? win32 : posix;
    const refusals = [];
    const refuse = (subject, reason) => {
        refusals.push({ subject, reason });
    };
    const entries = new Map(input.entries.filter((entry) => entry.kind === 'file').map((entry) => [entry.path, entry]));
    const paths = new Map(input.plan.tokens.map((token) => [token.name, token.path]));
    const refusedHosts = new Set();
    const targets = new Map();
    const unmapped = new Map();
    const files = [];
    for (const file of input.hostFiles) {
        const at = bundleHostFilePath(file.host, file.kind, file.project, file.path);
        const places = input.places.get(file.host) ?? { kind: 'none', reason: 'is not a host this teamrig ships' };
        if (places.kind === 'none') {
            if (!refusedHosts.has(file.host)) {
                refusedHosts.add(file.host);
                refuse(`${BUNDLE_HOSTS}/${file.host}`, `${places.reason}; its files cannot go in on this machine`);
            }
            continue;
        }
        const place = places.folders.find((folder) => folder.kind === file.kind && folder.project === file.project);
        if (place === undefined) {
            refuse(bundleHostFolder(file.host, file.kind, file.project), `${file.host} keeps no ${file.kind} folder for ${forWhom(file.project)} on this machine`);
            continue;
        }
        const target = rules.join(place.folder, ...file.path.split('/'));
        if (!isCarried(place.folder, target, place.namePrefixes, rules)) {
            refuse(at, `is no file of the imported teams' own ${file.kind} names (${(place.namePrefixes ?? []).join(', ') || 'none'})`);
            continue;
        }
        const held = targets.get(targetKey(target));
        if (held !== undefined) {
            refuse(at, `lands on ${target}, where ${held} lands too`);
            continue;
        }
        targets.set(targetKey(target), at);
        const resolved = resolvedTextEntry(entries, at, file, paths, input.platform);
        if ('problem' in resolved) {
            refuse(at, resolved.problem);
            continue;
        }
        for (const name of resolved.unmapped.filter((name) => !unmapped.has(name))) {
            unmapped.set(name, at);
        }
        const projectFolder = file.project === undefined ? undefined : input.projects.get(file.project);
        const { host, kind, project, path } = file;
        files.push({ host, kind, project, projectFolder, folder: place.folder, path, target, text: resolved.text, size: resolved.size, sha256: resolved.sha256 });
    }
    const refusedAlready = new Set(input.plan.refusals.map((refusal) => refusal.subject));
    for (const [name, first] of unmapped) {
        const refusal = unmappedRefusal(name, first);
        if (!refusedAlready.has(refusal.subject)) {
            refusals.push(refusal);
        }
    }
    return { files, refusals };
}

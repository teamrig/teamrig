import { isRecord } from "../core/guards.js";
import { issueRef } from "./map.js";
/**
 * The area labels on the open issues of each repository a writing sync read (T5797, design #2596 item 5), so `check`
 * can tell the lead of an `area:*` label `github.areaOwners` does not map without reading GitHub: an issue with such a
 * label goes to the repository's session or the lead, thread by thread, until the map names it.
 */
/** The version of the area labels file; a file of another reads as no label seen. */
export const AREA_LABELS_FILE_FORMAT = 1;
/** The prefix that makes a label an area label, matched in lowercase as GitHub matches labels. */
export const AREA_LABEL_PREFIX = 'area:';
/** The area labels, in lowercase, on the open `issues` of one repository, each with the ref of the lowest-numbered issue carrying it. */
export function areaLabelsOf(issues) {
    const found = new Map();
    for (const issue of issues) {
        if (issue.state !== 'open') {
            continue;
        }
        for (const label of new Set(issue.labels.map((name) => name.toLowerCase()))) {
            const seen = found.get(label);
            if (label.startsWith(AREA_LABEL_PREFIX) && (seen === undefined || issue.number < seen.number)) {
                found.set(label, { ref: issueRef(issue.repo, issue.number), number: issue.number });
            }
        }
    }
    return new Map([...found].map(([label, seen]) => [label, seen.ref]));
}
/**
 * `before` with each repository in `read` taken from this sync: replaced after a whole read, so a label no open issue
 * carries any more goes; added to after a cut one. A repository it did not read keeps what it had.
 */
export function mergeAreaLabels(before, read) {
    const merged = new Map(before);
    for (const [repo, found] of read) {
        merged.set(repo, found.cut ? new Map([...(before.get(repo) ?? []), ...found.labels]) : found.labels);
    }
    return merged;
}
/** Each area label `labels` holds that `areaOwners` lacks, sorted, with the first ref seen carrying it. */
export function unmappedAreaLabels(labels, areaOwners) {
    const found = new Map();
    for (const repo of [...labels.keys()].sort()) {
        for (const [label, ref] of labels.get(repo) ?? new Map()) {
            if (!areaOwners.has(label) && !found.has(label)) {
                found.set(label, ref);
            }
        }
    }
    return [...found].sort(([a], [b]) => a.localeCompare(b)).map(([label, ref]) => ({ label, ref }));
}
/** The labels `text` holds. A file that is not one, or of another format, reads as none: the warning waits for the next writing sync. */
export function parseAreaLabels(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return new Map();
    }
    const repos = isRecord(parsed) && parsed['format'] === AREA_LABELS_FILE_FORMAT ? parsed['repos'] : undefined;
    if (!isRecord(repos)) {
        return new Map();
    }
    const labels = new Map();
    for (const [repo, held] of Object.entries(repos)) {
        if (isRecord(held)) {
            labels.set(repo, new Map(Object.entries(held).filter((entry) => typeof entry[1] === 'string')));
        }
    }
    return labels;
}
/** The file of `labels`, repositories and labels sorted, read back by parseAreaLabels. */
export function formatAreaLabels(labels) {
    const repos = Object.fromEntries([...labels].sort(([a], [b]) => a.localeCompare(b)).map(([repo, held]) => [repo, Object.fromEntries([...held].sort(([a], [b]) => a.localeCompare(b)))]));
    return `${JSON.stringify({ format: AREA_LABELS_FILE_FORMAT, repos }, null, 2)}\n`;
}

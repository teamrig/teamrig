import { isRecord } from '../core/guards.ts';
import type { HostIssue } from '../issues/issue.ts';
import { issueRef } from './map.ts';

/**
 * The area labels on the open issues of each repository a writing sync read (T5797, design #2596 item 5), so `check`
 * can tell the lead of an `area:*` label `github.areaOwners` does not map without reading GitHub: an issue with such a
 * label goes to the repository's session or the lead, thread by thread, until the map names it.
 */

/** The version of the area labels file; a file of another reads as no label seen. */
export const AREA_LABELS_FILE_FORMAT = 1;

/** The prefix that makes a label an area label, matched in lowercase as GitHub matches labels. */
export const AREA_LABEL_PREFIX = 'area:';

/** Each repository, `owner/name`, to each area label in lowercase on its open issues and the ref of the first issue carrying it. */
export type AreaLabels = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** The area labels, in lowercase, on the open `issues` of one repository, each with the ref of the lowest-numbered issue carrying it. */
export function areaLabelsOf(issues: readonly HostIssue[]): ReadonlyMap<string, string> {
  const found = new Map<string, { readonly ref: string; readonly number: number }>();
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

/** What one sync found in one repository: its area labels, and whether the read of open issues stopped at its cap. */
export interface AreaRead {
  readonly labels: ReadonlyMap<string, string>;
  /** True for a read cut at its cap (HostList.cut): an issue it missed may still carry a label, so none is dropped. */
  readonly cut: boolean;
}

/**
 * `before` with each repository in `read` taken from this sync: replaced after a whole read, so a label no open issue
 * carries any more goes; added to after a cut one. A repository it did not read keeps what it had.
 */
export function mergeAreaLabels(before: AreaLabels, read: ReadonlyMap<string, AreaRead>): AreaLabels {
  const merged = new Map(before);
  for (const [repo, found] of read) {
    merged.set(repo, found.cut ? new Map([...(before.get(repo) ?? []), ...found.labels]) : found.labels);
  }
  return merged;
}

/** Each area label `labels` holds that `areaOwners` lacks, sorted, with the first ref seen carrying it. */
export function unmappedAreaLabels(labels: AreaLabels, areaOwners: ReadonlyMap<string, string>): Array<{ readonly label: string; readonly ref: string }> {
  const found = new Map<string, string>();
  for (const repo of [...labels.keys()].sort()) {
    for (const [label, ref] of labels.get(repo) ?? new Map<string, string>()) {
      if (!areaOwners.has(label) && !found.has(label)) {
        found.set(label, ref);
      }
    }
  }
  return [...found].sort(([a], [b]) => a.localeCompare(b)).map(([label, ref]) => ({ label, ref }));
}

/** The labels `text` holds. A file that is not one, or of another format, reads as none: the warning waits for the next writing sync. */
export function parseAreaLabels(text: string): AreaLabels {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Map();
  }
  const repos = isRecord(parsed) && parsed['format'] === AREA_LABELS_FILE_FORMAT ? parsed['repos'] : undefined;
  if (!isRecord(repos)) {
    return new Map();
  }
  const labels = new Map<string, ReadonlyMap<string, string>>();
  for (const [repo, held] of Object.entries(repos)) {
    if (isRecord(held)) {
      labels.set(repo, new Map(Object.entries(held).filter((entry): entry is [string, string] => typeof entry[1] === 'string')));
    }
  }
  return labels;
}

/** The file of `labels`, repositories and labels sorted, read back by parseAreaLabels. */
export function formatAreaLabels(labels: AreaLabels): string {
  const repos = Object.fromEntries([...labels].sort(([a], [b]) => a.localeCompare(b)).map(([repo, held]) => [repo, Object.fromEntries([...held].sort(([a], [b]) => a.localeCompare(b)))]));
  return `${JSON.stringify({ format: AREA_LABELS_FILE_FORMAT, repos }, null, 2)}\n`;
}

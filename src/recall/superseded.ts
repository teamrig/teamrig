/** A confirmed record as the chain of replacements sees it. Only confirmed records come here, so no draft or dropped one replaces anything. */
export interface RecordLink {
  readonly id: string;
  /** The ids of the records it replaces. */
  readonly supersedes: readonly string[];
}

/** What names the newest record that replaces a given one, or undefined for a record nothing replaces. */
export function newestRecords(records: readonly RecordLink[]): (id: string) => string | undefined {
  const newer = new Map<string, string[]>();
  for (const { id, supersedes } of records) {
    for (const older of supersedes) {
      newer.set(older, [...(newer.get(older) ?? []), id]);
    }
  }
  return (id) => {
    const reached = new Set<string>();
    const next = [...(newer.get(id) ?? [])];
    for (let at = next.pop(); at !== undefined; at = next.pop()) {
      if (at !== id && !reached.has(at)) {
        reached.add(at);
        next.push(...(newer.get(at) ?? []));
      }
    }
    // Records that replace each other in a ring have no end, so the newest of the others stands for one.
    const ends = [...reached].filter((record) => !newer.has(record));
    return (ends.length > 0 ? ends : [...reached]).sort((a, b) => numberOf(b) - numberOf(a))[0];
  };
}

/** The number in `C<n>`: ids are given in order, so a higher one was written later. */
function numberOf(id: string): number {
  return Number(id.slice(1));
}

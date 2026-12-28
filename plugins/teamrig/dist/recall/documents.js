export const SECRET_SKIP = 'it holds a value that looks like a secret';
/**
 * Holds every text of every document to the secret shapes before an index stores anything of it: one hit leaves the
 * whole document out, counted and named by its path. A path or a reason that holds one itself is told without it.
 */
export function screenReads(sources, secrets) {
    const secret = (text) => secrets.hitsIn(text).length > 0;
    const documents = [];
    const records = [];
    const reads = sources.map(({ source, read, documents: found, skipped }) => {
        const left = [...skipped];
        for (const document of found) {
            const { path, title, body, record } = document;
            if (record !== undefined) {
                records.push({ id: record.id, supersedes: record.supersedes, path: secret(path) ? record.id : path });
            }
            if (secret([path, title, body, record?.model ?? ''].join('\n'))) {
                left.push({ path, why: SECRET_SKIP });
            }
            else {
                documents.push(document);
            }
        }
        return {
            source,
            read,
            skipped: left.map(({ path, why }) => ({
                path: secret(path) ? `a ${source} whose path looks like it holds a secret` : path,
                why: secret(why) ? 'its problem names a value that looks like a secret' : why,
            })),
        };
    });
    return { documents, records, reads };
}
/** Each source's counts, `indexed` being what the index itself holds of it. */
export function sourceCounts(reads, indexed) {
    return reads.map((read) => ({ ...read, indexed: indexed(read.source) }));
}
/** Why the counts do not add up, or undefined when every document read was either indexed or skipped. */
export function countProblem(counts) {
    const lost = counts.filter(({ read, indexed, skipped }) => read !== indexed + skipped.length);
    return lost.length === 0
        ? undefined
        : `the counts do not add up: ${lost.map(({ source, read, indexed, skipped }) => `${source} read ${read}, indexed ${indexed}, skipped ${skipped.length}`).join('; ')}`;
}

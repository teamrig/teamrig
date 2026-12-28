/**
 * The recall index as its callers see it (#3903, step 2 of #2539): what the team already wrote, searchable by a plain
 * question. It is derived data, built from the sources and never written back, and this port names no store, so
 * another one can take its place with no change to a caller.
 */
/** What a document comes from, in the order a build reads them. */
export const RECALL_SOURCES = ['case', 'memory', 'skill', 'task'];

/**
 * The commands of a repository's private security advisories. The first changes who collaborates on them (T7373). The owner placed
 * it under the `github` group, since only GitHub's adapter keeps advisories (see `advisories.ts` beside this file), so
 * its name says the tool here, once, where the tool is picked: the command table, its usage line and its preview line
 * read this, and nothing outside composition spells the group word. Kept apart from `advisories.ts` so reading the
 * name loads no adapter.
 */
export const ADVISORY_COLLABORATORS_COMMAND = 'github advisory collaborators';

/** The command that accepts a private vulnerability report still in triage as a draft advisory (T7616), in the same group. */
export const ADVISORY_ACCEPT_COMMAND = 'github advisory accept';

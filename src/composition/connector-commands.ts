/**
 * The names of the commands under the `github` group, in one file: the command table reads them at every start of the
 * CLI, a guard's too, so each name in a file of its own would be one file more for every guard run to load (T7756).
 * The owner placed the first here (T7373), since of the trackers so far only GitHub keeps security advisories, and
 * discussions beside its issues: the tool's name is said here, once, where the tool is picked. The command table, its
 * usage lines and its preview lines read this, and nothing outside composition spells the group word. Kept apart from
 * `advisories.ts` beside this file, so reading a name loads no adapter.
 */

/** The command that changes who collaborates on a repository's private security advisories (T7373). */
export const ADVISORY_COLLABORATORS_COMMAND = 'github advisory collaborators';

/** The command that accepts a private vulnerability report still in triage as a draft advisory (T7616). */
export const ADVISORY_ACCEPT_COMMAND = 'github advisory accept';

/** The command that posts one answer in an open advisory's private thread (T8118). */
export const ADVISORY_ANSWER_COMMAND = 'github advisory answer';

/** The command that opens a discussion on one of the team's repositories (T7756). */
export const DISCUSSION_CREATE_COMMAND = 'github discussion create';

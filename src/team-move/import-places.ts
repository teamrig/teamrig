/**
 * Where a team import keeps what no session may write. The install guard refuses those writes and runs before each
 * tool call, so these names stand apart from the import that uses them, and this file imports nothing (T8036).
 */

/** The import record's file in a team's folder; the install guard refuses a session's write to it. */
export const IMPORT_RECORD_PATH = 'state/imported.json';

/**
 * The folder under the kit home where an import stages its teams before it moves them into place: outside the teams
 * folder, which reads each folder in it as a team. The install guard refuses a session's write in it.
 */
export const STAGING_FOLDER = 'import-staging';

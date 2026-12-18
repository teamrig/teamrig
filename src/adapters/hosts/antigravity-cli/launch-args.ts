import type { SessionStart } from '../../../plugin-api/index.ts';

/** Antigravity CLI's program as installed on PATH (`agy` / `agy.exe`). */
export const PROGRAM = 'agy';

/** A start whose parts Antigravity CLI would misread as another flag, refused before the program runs. */
export class AntigravityLaunchRefusedError extends Error {
  override readonly name = 'AntigravityLaunchRefusedError';
}

/** The flag with its value, or nothing when the value is left to Antigravity CLI. */
function flag(name: string, value: string | undefined): readonly string[] {
  return value === undefined ? [] : [name, value];
}

/** `--conversation <id>`, refusing a conversation id starting with `-` so it cannot be read as another flag. */
function resumeArgs(resume: string | undefined): readonly string[] {
  if (resume === undefined) {
    return [];
  }
  if (resume.startsWith('-')) {
    throw new AntigravityLaunchRefusedError(`the Antigravity CLI conversation id to resume, ${JSON.stringify(resume)}, starts with "-" and would read as a flag; give the conversation id`);
  }
  return ['--conversation', resume];
}

/** `--add-dir <dir>` for each folder outside the workspace the session needs; refuses a folder starting with `-`. */
function addDirArgs(folders: readonly string[]): readonly string[] {
  return folders.flatMap((folder) => {
    if (folder.startsWith('-')) {
      throw new AntigravityLaunchRefusedError(`the folder to add to the workspace, ${JSON.stringify(folder)}, starts with "-" and would read as a flag; give its absolute path`);
    }
    return ['--add-dir', folder];
  });
}

/**
 * The `agy` arguments that start an interactive session as `start` says (`agy 1.5.22`+):
 * - `--model`, `--effort`, `--conversation` (the documented flag across agy versions, matching `steps.ts`),
 *   repeatable `--add-dir`, and `--prompt-interactive` (runs the initial prompt interactively and continues the
 *   session, handing the prompt whole as one argument).
 * - `start.settingsFile` is not passed: teamrig writes Claude Code settings keys (`attribution`, `skillOverrides`)
 *   into that file, whereas `agy --settings` reads Antigravity's own `settings.json` keys.
 * - `agy` has no CLI flag for a session's display name (`start.name` passes nothing).
 * - `restrictions` is left unset on the launcher because `agy`'s `--sandbox` is boolean rather than granular, so a
 *   start asking for a team restriction is refused by the core instead of silently weakened.
 */
export function launchArgs(start: SessionStart): readonly string[] {
  return [
    ...resumeArgs(start.resume),
    ...flag('--model', start.model),
    ...flag('--effort', start.effort),
    ...addDirArgs(start.writeFolders),
    ...flag('--prompt-interactive', start.prompt),
  ];
}

import type { SessionStart, StartRestrictions } from '../../../plugin-api/index.ts';

/** Antigravity CLI's program as installed on PATH (`agy` / `agy.exe`). */
export const PROGRAM = 'agy';

/**
 * Approval modes `agy --mode` accepts (`agy 1.5.22`+). Sandboxes and network are left empty/unset because `agy`'s
 * `--sandbox` is boolean rather than granular, so core refuses sandbox/network restrictions instead of weakening them.
 * `approvalOrder` ranks the modes strictest first, one per tier, as each asks before a strict superset of what the
 * next one asks for: `plan` holds file edits and commands, `accept-edits` makes edits but holds commands, `auto` asks
 * nothing (an account without it falls back to agy's default mode, which is no stricter).
 */
export const RESTRICTIONS: StartRestrictions = {
  sandboxes: [],
  approvals: ['accept-edits', 'auto', 'plan'],
  approvalOrder: [['plan'], ['accept-edits'], ['auto']],
};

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

/** `--mode <approval>`, refusing an approval value starting with `-` so it cannot be read as another flag. */
function approvalArgs(approval: string | undefined): readonly string[] {
  if (approval === undefined) {
    return [];
  }
  if (approval.startsWith('-')) {
    throw new AntigravityLaunchRefusedError(`the Antigravity CLI approval mode, ${JSON.stringify(approval)}, starts with "-" and would read as a flag; give one of ${RESTRICTIONS.approvals.join(', ')}`);
  }
  return ['--mode', approval];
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
 *   `--mode` (`accept-edits`, `auto`, `plan`), repeatable `--add-dir`, and `--prompt-interactive` (runs the
 *   initial prompt interactively and continues the session, handing the prompt whole as one argument).
 * - `start.settingsFile` is not passed: teamrig writes Claude Code settings keys (`attribution`, `skillOverrides`)
 *   into that file, whereas `agy --settings` reads Antigravity's own `settings.json` keys.
 * - `agy` has no CLI flag for a session's display name (`start.name` passes nothing).
 * - `RESTRICTIONS` lists `approvals` only (`sandboxes: []`, `network` unset) because `agy`'s `--sandbox` is boolean
 *   rather than granular, so a start asking for a sandbox or network restriction is refused by the core.
 * - `agy` loads no workspace/project settings file (none of `.agents/settings.json`, `.agents/settings.local.json`,
 *   or `.gemini/settings.json`) that can override `--mode`, so no `projectLoosening` reader is needed.
 */
export function launchArgs(start: SessionStart): readonly string[] {
  return [
    ...resumeArgs(start.resume),
    ...flag('--model', start.model),
    ...flag('--effort', start.effort),
    ...approvalArgs(start.approval),
    ...addDirArgs(start.writeFolders),
    ...flag('--prompt-interactive', start.prompt),
  ];
}

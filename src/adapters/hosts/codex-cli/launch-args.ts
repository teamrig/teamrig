import type { SessionStart, StartRestrictions, StartSandbox } from '../../../plugin-api/index.ts';

/** Codex CLI's program as npm installs it on PATH (`@openai/codex`'s `bin`), the native binary named the same. */
export const PROGRAM = 'codex';

/**
 * Turns off Codex's interactive shells on every start. With them on (the default in Codex 0.170.0), `exec_command`
 * opens a shell with `tty: true` and `write_stdin` then sends it lines no PreToolUse hook sees, so teamrig's shell guards
 * would judge only the bare shell. Off, `exec_command` refuses a tty and `write_stdin` into a shell without one fails
 * (T5270 F2). A `-c` override beats both the root `[features]` of the person's config.toml, where `setup hooks --host
 * codex` writes the same key for sessions started outside teamrig, and the features of a profile chosen with
 * `--profile`, which Codex applies over the root ones: Codex 0.171 drops the `tty` parameter from `exec_command` in
 * `codex -p <name> -c features.unified_exec_tty=false debug prompt-input` while `<name>.config.toml` turns it on (T5361).
 */
export const NO_TTY_SHELLS: readonly string[] = ['-c', 'features.unified_exec_tty=false'];

/** Each sandbox of teamrig's in Codex's word for `--sandbox` (Codex 0.170.0 `SandboxMode`). */
const CODEX_SANDBOX: { readonly [Sandbox in StartSandbox]: string } = {
  'read-only': 'read-only',
  'workspace-write': 'workspace-write',
  none: 'danger-full-access',
};

/**
 * What `launchArgs` passes: every sandbox, and the approval words `--ask-for-approval` takes (`on-failure` is the
 * older name of `on-request`). Codex's `granular` approval is a config table no flag sets, so it is not one. The network
 * is pinned under workspace-write by `workspaceWriteArgs`. The order runs from `untrusted`, which asks before most
 * steps, to `never`, which asks before none; `on-request` and `on-failure` share a tier, as neither asks before every
 * step the other does.
 */
export const RESTRICTIONS: StartRestrictions = {
  sandboxes: ['read-only', 'workspace-write', 'none'],
  approvals: ['untrusted', 'on-request', 'on-failure', 'never'],
  approvalOrder: [['untrusted'], ['on-request', 'on-failure'], ['never']],
  network: true,
};

/** The Codex config table that holds the workspace-write sandbox's settings. */
export const WORKSPACE_WRITE_TABLE = 'sandbox_workspace_write';

/**
 * The `[sandbox_workspace_write]` keys a workspace-write start pins, so a trusted project's `.codex/config.toml`, which
 * sits in the model's own workspace, cannot widen the sandbox for the next session: no write root past the
 * workspace, neither temp folder, and the network only when the start turns it on (unset is off, Codex's own default).
 * `-c` beats the project layer on each of the four (probe T6078, Codex CLI 0.171, security verdict T6079 E4).
 */
function workspaceWriteArgs(network: boolean | undefined): readonly string[] {
  return [
    '-c',
    `${WORKSPACE_WRITE_TABLE}.writable_roots=[]`,
    '-c',
    `${WORKSPACE_WRITE_TABLE}.network_access=${network === true}`,
    '-c',
    `${WORKSPACE_WRITE_TABLE}.exclude_tmpdir_env_var=true`,
    '-c',
    `${WORKSPACE_WRITE_TABLE}.exclude_slash_tmp=true`,
  ];
}

/**
 * `--add-dir` for each folder the session's own edits need outside its project, so its shell and patches write its
 * team's task files there. Codex adds each as a write root beside the `writable_roots=[]` pin, which
 * still drops a project config's roots and the temp folders (probe T5989, Codex CLI 0.171). A folder starting with
 * `-` would read as a flag of Codex's; the core passes absolute paths, which never do, so such a folder is refused.
 */
function addDirArgs(folders: readonly string[]): readonly string[] {
  return folders.flatMap((folder) => {
    if (folder.startsWith('-')) {
      throw new CodexLaunchRefusedError(`the folder to add as a write root, ${JSON.stringify(folder)}, starts with "-" and would read as a flag; give its absolute path`);
    }
    return ['--add-dir', folder];
  });
}

/**
 * Whether a start's sandbox takes added write roots: only a start that asks for workspace-write. Codex exits 1 at the
 * start ("Error adding directories") on an `--add-dir` its effective sandbox cannot take, and a start that leaves the
 * sandbox to the person's config cannot know that sandbox: an untrusted project defaults to read-only (owner live
 * proof T6195 step 3, Codex CLI 0.172, T7648). Read-only writes nowhere by design and full access already writes
 * there, so neither gets one either.
 */
function takesWriteRoots(sandbox: SessionStart['sandbox']): boolean {
  return sandbox === 'workspace-write';
}

/** The flag with its value, or nothing when the value is left to Codex CLI. */
function flag(name: string, value: string | undefined): readonly string[] {
  return value === undefined ? [] : [name, value];
}

/** A start whose parts Codex CLI would read as something else, refused before the program runs. */
export class CodexLaunchRefusedError extends Error {
  override readonly name = 'CodexLaunchRefusedError';
}

/**
 * The resume subcommand with its session id. The id is a positional argument, so one starting with `-` would read as
 * a flag of Codex's; a real Codex session id never does, so such an id is refused rather than passed.
 */
function resumeArgs(resume: string | undefined): readonly string[] {
  if (resume === undefined) {
    return [];
  }
  if (resume.startsWith('-')) {
    throw new CodexLaunchRefusedError(`the Codex CLI session id to resume, ${JSON.stringify(resume)}, starts with "-" and would read as a flag; give the id Codex printed`);
  }
  return ['resume', resume];
}

/**
 * The `codex` arguments that start a session as `start` says. A resume is Codex's `resume <SESSION_ID>` subcommand
 * (Codex 0.170.0, `cli_main.rs`), which takes the same session flags after it; the model is `--model`, the effort the
 * `model_reasoning_effort` config key through `-c`, left out by the core when the config files already give it
 * (config-effort.ts), as any such `-c` runs the TUI outside the shared server `codex queue` reaches; the first prompt
 * goes last, after `--`, so a prompt starting with `-` stays the prompt and is never read as a flag.
 *
 * The sandbox is `--sandbox` in Codex's word for it, the approval `--ask-for-approval`; both beat the person's
 * config.toml and a profile's for this session. Under workspace-write the network, write roots and temp folders are
 * pinned too (`workspaceWriteArgs`), unless the person's own config already holds them (`pinsInConfig`, config-pins.ts). The start's write folders are added as write roots (`addDirArgs`) to a sandbox
 * that takes them (`takesWriteRoots`).
 *
 * Codex has no flag for a session's shown name or for a settings file loaded over the person's own, so `name` and
 * `settingsFile` pass nothing, nor `pluginDirs`, which a start refuses for Codex before it runs (no `pluginManifest`):
 * the declaration keeps `sessions.open` partial and names both.
 */
export function launchArgs(start: SessionStart): readonly string[] {
  return [
    ...resumeArgs(start.resume),
    ...NO_TTY_SHELLS,
    ...flag('--model', start.model),
    ...(start.effort === undefined ? [] : ['-c', `model_reasoning_effort=${start.effort}`]),
    ...flag('--sandbox', start.sandbox === undefined ? undefined : CODEX_SANDBOX[start.sandbox]),
    ...(start.sandbox === 'workspace-write' && !start.pinsInConfig ? workspaceWriteArgs(start.network) : []),
    ...(takesWriteRoots(start.sandbox) ? addDirArgs(start.writeFolders) : []),
    ...flag('--ask-for-approval', start.approval),
    ...(start.prompt === undefined ? [] : ['--', start.prompt]),
  ];
}

import { KIT_NAME } from './home.ts';

/**
 * The commands whose write changes a permission: Claude Code's settings (the permission and auto-mode rules, the
 * status line), the settings a backup restores, a host's hooks file the person keeps (one whose host runs each
 * handler it lists), the team config's own format, which teamrig version every host's hooks run, or what runs at
 * login (T3083; core rule 6 makes permissions an owner gate), or that moves a team's data out or in or out of its tree
 * (`team export`, `team import`, `team detach`, T5950), or freezes or thaws the copy a move left (`team moved`,
 * `team unmove`, T6037).
 * Each previews without `--yes` and writes with it. Their write is refused where an agent's host runs it (a mark of the host's is set: an agent's tool call, a script it runs, a hook)
 * and on a host that tells no such run from the person's, and the exec guard refuses a tool call that runs one; a
 * typed `/teamrig <command> --yes`, which the plugin's mod runs with the host's own environment, and the owner's own
 * terminal still write. Keyed by the command's group, then its actions.
 */
export const SETTINGS_WRITERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['automode', new Set(['install', 'uninstall'])],
  ['config', new Set(['migrate'])],
  // Moves the code behind every host's guards, a rollback to older guards or a release fetched by tag included (T5278
  // design D, C1, C3), or takes it out with a host's hook lines; auto-update lets a session start move it (T6180).
  ['kit', new Set(['use', 'install', 'update', 'uninstall', 'auto-update'])],
  ['permissions', new Set(['trim'])],
  ['restore', new Set(['install'])],
  // hosts installs teamrig's plugin through each AI CLI's own program, or writes a host's hooks as `setup hooks` does
  // (T6961); `setup skills` stays out: it copies the installed plugin's own skills, no hook, setting or permission.
  ['setup', new Set(['restore', 'hooks', 'hosts'])],
  ['statusline', new Set(['install'])],
  ['steps', new Set(['run'])],
  // Export copies whole registers, notes and memory to any folder, so a session could carry a team's data off the
  // machine in one line; import writes whole teams, configs and roles included, from one (T5476 design, owner-run verbs);
  // detach rewrites a team's roles and rules, so its work is approved by its own sessions from then on (T5469); moved
  // and unmove decide which machine's copy of a team works (T6037), so a session could thaw a frozen copy beside the live one.
  ['team', new Set(['export', 'import', 'detach', 'moved', 'unmove'])],
]);

/**
 * The settings writers that are a command of one word: `install` sets the kit and every AI CLI's hooks and plugin up
 * in one run (T7017), the writes of `kit install` and `setup hosts` together.
 */
export const SETTINGS_WRITER_WORDS: ReadonlySet<string> = new Set(['install']);

const TEAM_MOVE_EFFECT = "copies whole teams' registers, notes and memory out to a bundle folder or in from one, a move of team data only the owner makes";

/**
 * What a settings writer's write changes, said in its refusal, by the whole command, else by its group, so a refusal
 * of `team "$X" --yes` names one too; a command whose group is not named here changes settings or hooks.
 */
const WRITE_EFFECTS: ReadonlyMap<string, string> = new Map([
  ['team detach', "writes a team's config, roles and rules as a root team of its own, a change of who approves its work only the owner makes"],
  ['team moved', "freezes a team's copy on this machine so its writes are refused, a choice of which machine's copy works only the owner makes"],
  ['team unmove', "thaws a team's frozen copy so it takes writes beside the copy it moved to, a choice of which machine's copy works only the owner makes"],
  ['team', TEAM_MOVE_EFFECT],
  [
    'install',
    "installs the teamrig version every host's hooks run and sets teamrig up in each AI CLI found (its plugin, hooks and skills), a change only the owner makes",
  ],
]);

/** What `command`'s write changes, by the whole command, else its group. */
function writeEffectOf(command: string): string {
  return WRITE_EFFECTS.get(command) ?? WRITE_EFFECTS.get(command.split(' ')[0] ?? '') ?? SETTINGS_EFFECT;
}

const SETTINGS_EFFECT =
  "changes Claude Code's settings, a host's hooks, the team config's format, the teamrig version the hooks run or what runs at login, permissions only the owner changes";

/** The switch that turns a settings writer's preview into its write. */
export const WRITE_SWITCH = 'yes';

/** True when the command (its words joined, `permissions trim`, or one word, `install`) is a settings writer. */
export function isSettingsWriter(command: string): boolean {
  const [group, action, ...more] = command.split(' ');
  if (group === undefined || more.length > 0) {
    return false;
  }
  return action === undefined ? SETTINGS_WRITER_WORDS.has(group) : (SETTINGS_WRITERS.get(group)?.has(action) ?? false);
}

/**
 * Why a settings writer's write is refused where an agent runs it, and the routes the owner runs it by. `mark` is
 * the host's variable that showed the run to be an agent's; the exec guard, which refuses the tool call itself, names
 * none where its own run shows none.
 */
export function settingsWriteRefusal(command: string, mark: string | undefined): string {
  const line = `${KIT_NAME} ${command} --${WRITE_SWITCH}`;
  const shown = mark === undefined ? '' : `${mark} is set: `;
  return (
    `\`${line}\` ${writeEffectOf(command)}, so it is refused where an agent runs it (${shown}an agent's tool call, a script it ` +
    `runs or a hook); run it without --${WRITE_SWITCH} for its preview, and the owner types \`/${line}\` in a tab or ` +
    'runs it in their own terminal.'
  );
}

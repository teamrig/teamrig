import { KIT_NAME } from './home.ts';

/**
 * The commands whose write changes a permission: Claude Code's settings (the permission and auto-mode rules, the
 * status line), the settings a backup restores, a host's hooks file the person keeps (one whose host runs each
 * handler it lists), the team config's own format, which teamrig version or release channel every host's hooks run
 * (`channel`, T5234), or what runs at login (T3083; core rule 6 makes permissions an owner gate), or that moves a
 * team's data out or in or out of its tree (`team export`, `team import`, `team detach`, T5950), or freezes or thaws
 * the copy a move left (`team moved`, `team unmove`, T6037).
 * Each previews without `--yes` and writes with it. Their write is refused where an agent's host runs it (a mark of
 * the host's is set: an agent's tool call, a script it runs, a hook) and on a host that tells no such run from the
 * person's, and the exec guard refuses a tool call that runs one; a
 * typed `/teamrig <command> --yes`, which the plugin's mod runs with the host's own environment, and the owner's own
 * terminal still write. Keyed by the command's group, then its actions.
 */
export const SETTINGS_WRITERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['automode', new Set(['install', 'uninstall'])],
  // Points the host's teamrig marketplace at another release branch and reinstalls the plugin from it, so it moves the
  // code behind every host's guards (security T5232 N3).
  ['channel', new Set(['stable', 'preview'])],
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
  ['channel', "moves the host's teamrig plugin to another release channel and reinstalls it, the code behind every guard, a change only the owner makes"],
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

/** A group of commands that write on every run, and what their write changes, said in their refusal. */
interface PersonWriter {
  readonly actions: ReadonlySet<string>;
  readonly effect: string;
}

/**
 * The commands that write on every run, with no preview: saving or removing a key in the host's credential store
 * (`key add`, `key remove`), and choosing whom this machine trusts over the relay (`relay pair`, `join`, `accept`,
 * `revoke`) or which relay and issuer it uses (`relay use`, `relay issuer`, T7812). Their own check, a terminal on both
 * ends, passes a session that fakes one with a pty wrapper (security T5226 N-b), but the host's mark is still set there:
 * so, like a settings writer's write, they are refused where an agent's host runs them and on a host that tells no such
 * run from the person's, and the exec guard refuses a tool call that runs one (T5234). They read the key or the pairing
 * words from the person's own typing, so `/teamrig`, which the mod runs with no terminal, cannot run them either: the
 * person's own terminal is their one route. Keyed by group.
 */
export const PERSON_WRITERS: ReadonlyMap<string, PersonWriter> = new Map([
  ['key', { actions: new Set(['add', 'remove']), effect: "saves or removes a key in the host's credential store, a person's own act" }],
  [
    'relay',
    {
      actions: new Set(['pair', 'join', 'accept', 'revoke', 'use', 'issuer']),
      effect: "changes which machines this one trusts or which relay carries its mail, a person's own act",
    },
  ],
]);

/** True when the command (its words joined, `key add`) is a person writer. */
export function isPersonWriter(command: string): boolean {
  const [group, action, ...more] = command.split(' ');
  return group !== undefined && action !== undefined && more.length === 0 && (PERSON_WRITERS.get(group)?.actions.has(action) ?? false);
}

/**
 * Why a person writer is refused where an agent runs it, and the route the person runs it by. `mark` is as in
 * `settingsWriteRefusal`; `command` may be only the group when the exec guard cannot read the action.
 */
export function personWriteRefusal(command: string, mark: string | undefined): string {
  const effect = PERSON_WRITERS.get(command.split(' ')[0] ?? '')?.effect ?? "is a person's own act";
  const shown = mark === undefined ? '' : `${mark} is set: `;
  return (
    `\`${KIT_NAME} ${command}\` ${effect}, so it is refused where an agent runs it (${shown}an agent's tool call, a script ` +
    'it runs or a hook); the person runs it in their own terminal.'
  );
}

/** Why a settings writer's write or a person writer's run is refused where an agent runs it, by the command's group. */
export function agentWriteRefusal(command: string, mark: string | undefined): string {
  return PERSON_WRITERS.has(command.split(' ')[0] ?? '') ? personWriteRefusal(command, mark) : settingsWriteRefusal(command, mark);
}

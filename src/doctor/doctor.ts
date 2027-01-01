import { quietSpanOf } from '../budget/holds.ts';
import { isDefaultModel } from '../config/launch.ts';
import type { Roster } from '../config/roster.ts';
import { describeNameClash, describeTreeProblem, type NameClash, type TreeProblem } from '../config/tree.ts';
import type { BudgetConfig, ContextFilesConfig, KitConfig, LaunchConfig, RefreshConfig } from '../config/types.ts';
import { privacyProblem, type FolderPrivacyVerdict } from '../core/folder-privacy.ts';
import type { Env } from '../core/home.ts';
import { isReservedName, RESERVED_RULE } from '../core/ids.ts';
import type { PathKind } from '../core/path-probe.ts';
import { MS_PER_DAY, MS_PER_MINUTE, utcMinuteOf } from '../core/time.ts';
import type { TimeZone } from '../core/zone.ts';
import { unreadSince } from '../inbox/inbox.ts';
import type { Unread } from '../inbox/unread.ts';
import type { RenameLogRead } from '../names/rename.ts';
import type { PermissionsAnswer, RoutingOverride } from '../ports/host/index.ts';
import { wideAllowText } from '../permissions/report.ts';
import type { WideAllow } from '../permissions/trim.ts';
import type { SharedTaskId } from '../register/shared-ids.ts';
import { describeRequirement, type RequirementProblem } from '../requirements/requirements.ts';
import { handoverSizeWarning } from '../refresh/decide.ts';
import { restoreMissingDetail } from '../restore/logon.ts';
import { CONTEXT_MAX_CHARS, TEAM_RULES_MAX_CHARS } from '../rules/pack.ts';
import type { ContextFiles } from './context-files.ts';
import { missingDenyLines, type SettingsDeny } from './deny-lines.ts';
import type { SessionList, SessionListKind, SessionLists } from './session-lists.ts';
import type { SettingsEnv } from './settings-env.ts';
import type { ShellHistory } from './shell-history.ts';

/**
 * Days an inbox may wait with unread lines and no read before doctor flags it. Hard-coded for now;
 * a candidate config key if teams want it tighter or looser.
 */
export const UNREAD_INBOX_DAYS = 7;

/**
 * - `requirement`: something teamrig needs beside itself is missing or too old (git, Claude Code, Node.js);
 * - `name-gone`: a name of a session no longer on the team;
 * - `name-shared`: a current name two sessions share, or a session's former name another holds now;
 * - `name-config`: a config name the rename log never gave the session (the config was edited to rename);
 * - `name-reserved`: a session's current name Claude Code keeps for itself, so no message reaches it (an older rename
 *   record, or the default `<team>-<id>`);
 * - `rename-log`: damaged or newer lines in the rename log;
 * - `inbox-orphan`: an inbox no session on the team reads;
 * - `inbox-unread`: unread lines and no read for over `UNREAD_INBOX_DAYS` days;
 * - `rules-long`: a rules.md longer than a session is shown at start;
 * - `lead-start`: the lead's real start past Claude Code's cap, or a rules.md that fits the team rules share yet reaches
 *   the lead only as a pointer, as the core rules, the lead's lines and its notes leave too little room (T2231);
 * - `context-size`: CLAUDE.md files, a memory index or a skill listing over its `contextFiles` budget, re-read every call;
 * - `context-lists`: the lists the newest session's context holds (skills, deferred tools, agent types, MCP server
 *   instructions) over their `contextFiles` budget, re-read every call;
 * - `tree-id`, `tree-parent`, `tree-loop`, `tree-depth`, `tree-children`: a broken link in the
 *   team's tree of teams (see `TreeProblem`);
 * - `name-two-teams`: a session name this team shares with another team, though names are machine-wide;
 * - `effort-env`: the host's effort override variable set (Claude Code: `CLAUDE_CODE_EFFORT_LEVEL`), which beats every
 *   effort a session or helper is given;
 * - `model-env`: the host's helper model override variable set (Claude Code: `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`), which
 *   beats every per-call helper model;
 * - `settings-json`: a Claude Code settings file that is not a JSON object, so its `env` block went unchecked;
 * - `launch-effort`: a session's `launch` names a model but no effort, so it starts at the model's default effort;
 * - `launch-model`: a session's `launch` names a model this host does not run, so `open` refuses to start it;
 * - `allow-wide`: local allow rules off `permissions.keepAllow` that approve a whole tool or program, so auto mode's
 *   classifier never sees those calls, or hold a credential saved with an approved command (`teamrig permissions trim`
 *   removes them, run by the owner);
 * - `quiet-ask`: `budget.quietHours.action` is `ask`, so a helper launch in the quiet hours waits on a permission prompt
 *   nobody at the host answers at night, and its tab stalls;
 * - `deny-missing`: secret deny lines (the host's deny lines for the platform) in no settings file a session reads, so a hook's allow or
 *   auto mode can approve a read of a credential file or an environment dump; the user pastes the lines printed; also a
 *   rules file the AI CLI could not read while every line is held, as the AI CLI skips that file's rules;
 * - `project-missing`: a `team.project` or `launch.<id>.project` that is no folder on this machine, so a tab `open`
 *   starts there refuses to launch;
 * - `shell-history`: a PowerShell history file that keeps every line typed in the console, a credential in a URL too,
 *   while no PowerShell profile sets a history handler or turns saving off;
 * - `page-webhook`: the page webhook the team's alerts (or a team's above) name gives no https URL, so an expired
 *   Claude login pages nobody until the day it is needed (T2349: host alerts dead 19 h unseen);
 * - `cli-path`: the kit home's bin folder is not on the user's PATH, so `teamrig` runs in no terminal of the user's
 *   own (T5095: the owner's `teamrig ui` was not found in PowerShell);
 * - `kit-home-open`: an account besides the user's can read the kit home, or teamrig cannot tell who can, so `serve`
 *   refuses to record its token there and the register, inboxes and handovers are readable to them (T7185, F2);
 * - `handover-long`: a session's handover past `refresh.handoverWarnBytes`, which its every fresh start reads whole,
 *   most often as it holds how-tos or code maps that belong in skills and reference files (T2537);
 * - `restore-missing`: no logon entry starts the restore while nobody ran `restore uninstall`, so a restart of this
 *   machine brings no session back, as on a machine a team was moved or imported to (T6908).
 */
export type FindingKind =
  | 'requirement'
  | 'name-gone'
  | 'name-shared'
  | 'name-config'
  | 'name-reserved'
  | 'rename-log'
  | 'inbox-orphan'
  | 'inbox-unread'
  | 'rules-long'
  | 'lead-start'
  | 'context-size'
  | 'context-lists'
  | TreeProblem['kind']
  | 'name-two-teams'
  | 'task-id-two-teams'
  | 'effort-env'
  | 'model-env'
  | 'settings-json'
  | 'launch-effort'
  | 'launch-model'
  | 'allow-wide'
  | 'quiet-ask'
  | 'deny-missing'
  | 'automode-install'
  | 'project-missing'
  | 'shell-history'
  | 'page-webhook'
  | 'cli-path'
  | 'kit-home-open'
  | 'handover-long'
  | 'restore-missing';

/** A session's handover file and its size in bytes, as `doctor` weighs it against `refresh.handoverWarnBytes`. */
export interface HandoverSize {
  readonly session: string;
  readonly path: string;
  readonly bytes: number;
}

/** A project folder the team config names, and what is at its path on this machine. */
export interface ConfiguredProject {
  /** The session whose `launch.<id>.project` it is; undefined for the team's `team.project`. */
  readonly session: string | undefined;
  readonly path: string;
  readonly kind: PathKind;
}

export interface Finding {
  readonly kind: FindingKind;
  readonly detail: string;
}

/** The wide allow rules of every settings file the team's sessions run under, as one finding. */
export interface AllowFinding extends Finding {
  readonly kind: 'allow-wide';
}

/** The secret deny lines no settings file the team's sessions read holds, as one finding. */
export interface DenyFinding extends Finding {
  readonly kind: 'deny-missing';
}

/**
 * The deny rules of the files a session in the project reads, the secret deny lines this machine's platform needs (the
 * host's deny lines), the person's own file a missing line goes into, and the host's words for adding lines there.
 */
export interface SecretDeny {
  readonly files: readonly SettingsDeny[];
  readonly lines: readonly string[];
  /** The host's `HostDenyRules.unreadableDropsAll`: one unreadable file drops every file's rules. */
  readonly unreadableDropsAll: boolean;
  readonly addTo: string;
  /** The host edits its deny lines (`HostDenyRules.edit`), so `teamrig install --yes` adds the missing ones. */
  readonly installAdds: boolean;
  howToAdd(file: string, lines: readonly string[]): string;
  /** The host's `HostDenyRules.effective` result when it has one; undefined on a host where a deny always beats an allow. */
  readonly effective?: PermissionsAnswer<readonly string[]>;
}

/** A context finding and the budget it runs over: at most one stands per budget, so the budget names it while it stands. */
export interface ContextFinding extends Finding {
  readonly kind: 'context-size' | 'context-lists';
  readonly budget: keyof ContextFilesConfig;
  /**
   * The files or folders whose text is over the budget. Only a one-file budget's path covers the finding in a task that
   * names it (`ONE_FILE_BUDGETS` in src/cli/unowned.ts); a total's are named for other reasons (#814).
   */
  readonly paths?: readonly string[];
}

/** A page webhook that gives no URL: the team whose alerts name it, by which key, and why, in words that hold neither the URL nor a path. */
export interface PageProblem {
  readonly team: string;
  readonly key: string;
  readonly problem: string;
}

/** Whether teamrig runs from the user's own terminals: its bin folder, the PATH it goes on, and the team's switch. */
export interface CliPathState {
  /** The kit home's bin folder, which holds the teamrig launchers. */
  readonly folder: string;
  /** Whether the kit home is the default one, the only one whose session starts add the folder. */
  readonly defaultHome: boolean;
  /** Where the user's PATH is kept (`UserPath.where`). */
  readonly where: string;
  readonly onPath: boolean;
  /** The team's `cliOnPath.enabled`: whether its session starts add the folder. */
  readonly enabled: boolean;
}

/** The restore's logon entry on this machine (T6908), on a system where teamrig sets one. */
export interface RestoreLogonState {
  /** Where the entry lives (`LogonEntry.where`). */
  readonly where: string;
  /** Whether the entry is there now, read live, never from the launcher record. */
  readonly present: boolean;
  /** Whether `restore uninstall` took it out last, so its absence is the person's choice (the launcher record's mark). */
  readonly uninstalled: boolean;
}

/** A session and the model and effort it starts on. */
export interface SessionLaunch {
  readonly id: string;
  /** As `launchOf` resolves it: the keys its entry leaves unset filled in. */
  readonly launch: LaunchConfig;
  /** The config key its model comes from (`launchModelKey`); absent, its own `launch.<id>.model`. */
  readonly modelKey?: string;
  /** Why the host would not run its model (`launchModelProblem`); absent when it would. */
  readonly modelProblem?: string;
}

/** The lead's start as the SessionStart hook gives it after a compaction, its live tasks block too. */
export interface LeadStart {
  readonly lead: string;
  readonly chars: number;
  /** What the start leaves the team rules files beside the parts it never cuts and its notes' shortest forms. */
  readonly room: number;
  /** The rules.md files with text the start shows only as a pointer, in the order it gives them. */
  readonly pointed: readonly string[];
}

export interface DoctorInput {
  /** What teamrig lacks on this machine (`RequirementsCheck`). */
  readonly requirements: readonly RequirementProblem[];
  readonly roster: Roster;
  /** The config's `names`, to spot a rename made by editing the config. */
  readonly configNames: KitConfig['names'];
  readonly renameLog: RenameLogRead & { readonly path: string };
  /** Every inbox, as `inbox status` reads it. */
  readonly inboxes: readonly Unread[];
  /**
   * The sessions `retire` took off the team and no hire brought back (the hire log). Their inboxes and former
   * names stay on purpose, readable by their id, so they are no orphan or gone name.
   */
  readonly retired: ReadonlySet<string>;
  /**
   * The rules.md files a session of the team is shown at start and their lengths: each team above it, root first,
   * then its own; those that exist.
   */
  readonly teamRules: readonly { readonly path: string; readonly chars: number }[];
  /** The lead's start as the SessionStart hook renders it after a compaction (`readLeadStart`). */
  readonly leadStart: LeadStart;
  /** What every call of a session in the project re-reads, and the team's budgets for it. */
  readonly contextFiles: { readonly read: ContextFiles; readonly budgets: ContextFilesConfig };
  /** The lists the newest session in the project holds in its context (`readSessionLists`); undefined with no transcript. */
  readonly sessionLists: SessionLists | undefined;
  /** The problems of the team's tree of teams, the session names it shares with other teams, and the task ids two of its registers hold. */
  readonly tree: { readonly problems: readonly TreeProblem[]; readonly clashes: readonly NameClash[]; readonly sharedIds: readonly SharedTaskId[] };
  /** The environment doctor runs in; only the variables that override a model or effort choice are read. */
  readonly env: Env;
  /** The host's variables that override a model or effort choice (`HostModels.routingOverrides`); none where the host knows no models. */
  readonly routingOverrides: readonly RoutingOverride[];
  /** The local allow rules off `permissions.keepAllow` that approve a whole tool or program or hold a credential (`readWideAllow`), as counts. */
  readonly wideAllow: WideAllow;
  /** The `env` blocks of the Claude Code settings files the team's sessions read (`readSettingsEnv`). */
  readonly settingsEnv: readonly SettingsEnv[];
  /** The deny rules of every file a session reads them from (`readDenyRules`); undefined on a host that keeps no permission rule. */
  readonly settingsDeny: SecretDeny | undefined;
  /** How teamrig's auto mode install stands for the team and the host rules that stop teamrig, as flag lines (`autoModeInstallTexts`, T6902); none when both are fine or the host keeps no permission rule. */
  readonly autoModeInstall: readonly string[];
  /** Each session on the team and the model and effort it starts on. */
  readonly launches: readonly SessionLaunch[];
  /** The project folders the config names, `team.project` first, then each `launch.<id>.project`. */
  readonly projects: readonly ConfiguredProject[];
  /** The user's PowerShell history file and profiles (`readShellHistory`). */
  readonly shellHistory: ShellHistory;
  /** Why the page webhook the team's alerts name gives no URL (`pageCheckOf`); undefined when it resolves or none is named. */
  readonly page: PageProblem | undefined;
  readonly cliPath: CliPathState;
  /** Who can read the kit home (`FolderPrivacy.judge`), judged at the folder it resolves to. */
  readonly kitHome: FolderPrivacyVerdict;
  /** The restore's logon entry; undefined on a system where teamrig sets none. */
  readonly restoreLogon: RestoreLogonState | undefined;
  /** The handover each session on the team has written, and the team's `refresh.handoverWarnBytes` (0: off). */
  readonly handovers: { readonly files: readonly HandoverSize[]; readonly warnBytes: RefreshConfig['handoverWarnBytes'] };
  /** The team's own budget switch and quiet hours: `quietHours` is no account key, so a child team is checked on its own. */
  readonly budget: Pick<BudgetConfig, 'enabled' | 'quietHours'>;
  readonly now: Date;
  /** The team's clock, which the findings' times are shown on. */
  readonly zone: TimeZone;
  /** The CLI name the fixes tell the user to run. */
  readonly command: string;
  /** The AI CLI the requirement fixes tell the user to restart; undefined when no adapter names it. */
  readonly host: string | undefined;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/**
 * Names that find the wrong session, or none: a removed session's (not a retired one's), a shared current one, a
 * former one taken over, a current one no message reaches.
 */
function nameFindings(input: DoctorInput): Finding[] {
  const { roster, command, retired } = input;
  const findings: Finding[] = [];
  const gone = new Map<string, string[]>();
  const shared = new Set<string>();
  for (const [name, holder] of roster.allNames()) {
    if (!roster.ids.includes(holder)) {
      if (!retired.has(holder)) {
        gone.set(holder, [...(gone.get(holder) ?? []), name]);
      }
      continue;
    }
    const current = roster.idsCalled(name);
    if (current.length > 1) {
      shared.add(name);
    } else if (current.length === 1 && !current.includes(holder)) {
      findings.push({ kind: 'name-shared', detail: `${name} was a name of ${holder} but is now the name of ${current.join(', ')}, so it no longer finds ${holder}` });
    }
  }
  for (const name of shared) {
    const ids = roster.idsCalled(name).join(', ');
    findings.push({ kind: 'name-shared', detail: `${name} is the name of ${ids}, so commands refuse it: give each its own with \`${command} rename\`` });
  }
  for (const [id, names] of gone) {
    const these = plural(names.length, 'was a name', 'were names');
    findings.push({ kind: 'name-gone', detail: `${names.join(', ')} ${these} of ${id}, which is no longer on the team: commands refuse them, filters read them as ${id}` });
  }
  for (const id of roster.ids) {
    const name = roster.nameOf(id);
    if (name !== undefined && isReservedName(name)) {
      findings.push({ kind: 'name-reserved', detail: `${name} (session ${id}) ${RESERVED_RULE}: give the tab another name with /rename, then record it with \`${command} rename ${id} <name>\`` });
    }
  }
  return findings;
}

/** A config name the rename log never gave the session: someone edited the config to rename it, and the log wins. */
function configFindings(input: DoctorInput): Finding[] {
  const { roster, renameLog, command } = input;
  return Object.entries(input.configNames).flatMap(([id, configured]): Finding[] => {
    const current = roster.nameOf(id);
    const logged = renameLog.renames.some((rename) => rename.id === id && (rename.from === configured || rename.to === configured));
    if (current === undefined || current === configured || logged) {
      return [];
    }
    const detail = `the config names ${id} "${configured}", but the rename log calls it ${current} and the log wins: to rename it, run \`${command} rename ${id} ${configured}\``;
    return [{ kind: 'name-config', detail }];
  });
}

function renameLogFindings(input: DoctorInput): Finding[] {
  const { path, unreadable, newer } = input.renameLog;
  const findings: Finding[] = [];
  if (unreadable > 0) {
    findings.push({ kind: 'rename-log', detail: `${path} has ${unreadable} damaged line(s), skipped: the names they record do not resolve until fixed` });
  }
  if (newer > 0) {
    findings.push({ kind: 'rename-log', detail: `${path} has ${newer} line(s) from a newer ${input.command}, skipped: no rename can be recorded until ${input.command} is updated` });
  }
  return findings;
}

/** When an inbox started waiting: its last read, else its first unread line; undefined when neither is known. */
function waitingSince(unread: Unread): Date | undefined {
  if (unread.mark !== null) {
    return new Date(unread.mark.at);
  }
  return unreadSince(unread);
}

/** Inboxes nobody reads: one keyed by no session id on the team (nor a retired one's), or unread lines with no read for days. */
function inboxFindings(input: DoctorInput): Finding[] {
  const { roster, now, retired, zone } = input;
  return input.inboxes.flatMap((unread): Finding[] => {
    const { area, mark } = unread;
    const count = unread.lines.length;
    if (retired.has(area)) {
      return [];
    }
    if (!roster.ids.includes(area)) {
      const found = roster.lookup(area);
      const hint = found.ok ? `; ${area} is a name of ${found.id}, whose inbox is keyed by its id` : '';
      const detail = `inbox ${area} (${count} unread) is no session's: inboxes are keyed by session id, so nobody reads it${hint}; nothing moves its lines`;
      return [{ kind: 'inbox-orphan', detail }];
    }
    const since = waitingSince(unread);
    if (count === 0 || (since !== undefined && now.getTime() - since.getTime() <= UNREAD_INBOX_DAYS * MS_PER_DAY)) {
      return [];
    }
    const read = mark === null ? 'has never read it' : `last read it ${zone.shortMinute(new Date(mark.at))}`;
    return [{ kind: 'inbox-unread', detail: `${area} has ${count} unread line(s) and ${read}: over ${UNREAD_INBOX_DAYS} days with no read` }];
  });
}

/** A team rules file a session gets only a pointer to, and the files shown before it with their length. */
interface PointedRules {
  readonly path: string;
  readonly chars: number;
  readonly shown: readonly string[];
  readonly used: number;
}

/**
 * Each team rules file a session gets only a pointer to, as `renderSessionContext` shares TEAM_RULES_MAX_CHARS: in
 * order, a file is shown while it fits beside the files shown before it, so a file that fits alone is named with them.
 */
function pointedByShare(teamRules: DoctorInput['teamRules']): PointedRules[] {
  const shown: string[] = [];
  let used = 0;
  const pointed: PointedRules[] = [];
  for (const rules of teamRules) {
    if (rules.chars === 0) {
      continue;
    }
    if (used + rules.chars <= TEAM_RULES_MAX_CHARS) {
      shown.push(rules.path);
      used += rules.chars;
      continue;
    }
    pointed.push({ path: rules.path, chars: rules.chars, shown: [...shown], used });
  }
  return pointed;
}

function rulesFindings(input: DoctorInput): Finding[] {
  return pointedByShare(input.teamRules).map(({ path, chars, shown, used }): Finding => ({
    kind: 'rules-long',
    detail:
      chars > TEAM_RULES_MAX_CHARS
        ? `${path} is ${chars} characters, more than the ${TEAM_RULES_MAX_CHARS} a session is shown at start, so sessions get only a pointer to it: shorten it to keep it in every session's context`
        : `${path} is ${chars} characters, but the team rules shown before it (${shown.join(', ')}) take ${used} of the ${TEAM_RULES_MAX_CHARS} a session is shown at start, so sessions get only a pointer to it: shorten one of them`,
  }));
}

/**
 * The lead's real start, which holds more than any other session's (its lines, the resets): past CONTEXT_MAX_CHARS
 * Claude Code shows it only a preview, and a rules file the TEAM_RULES_MAX_CHARS share holds (else `rules-long` names
 * it) can still reach it only as a pointer, as the parts no start cuts grew into the room the rules files had (T2231).
 */
function leadStartFindings(input: DoctorInput): Finding[] {
  const { lead, chars, room, pointed } = input.leadStart;
  const findings: Finding[] = [];
  if (chars > CONTEXT_MAX_CHARS) {
    findings.push({
      kind: 'lead-start',
      detail: `the lead ${lead}'s start is ${count(chars)} characters, more than the ${count(CONTEXT_MAX_CHARS)} Claude Code shows at start, so the lead sees only a preview of it: shorten the team's rules.md files or the config values the lead's lines quote`,
    });
  }
  const byShare = new Set(pointedByShare(input.teamRules).map((rules) => rules.path));
  for (const path of pointed.filter((file) => !byShare.has(file))) {
    findings.push({
      kind: 'lead-start',
      detail: `${path} reaches the lead ${lead} only as a pointer: its start keeps ${count(Math.max(0, room))} characters for the team rules files beside the core rules, the lead's lines and its notes, so the lead reads the file only when it follows the pointer: shorten the team's rules.md files`,
    });
  }
  return findings;
}

function count(value: number): string {
  return value.toLocaleString('en-US');
}

/** At about 4 characters a token, rounded to the hundred: enough to weigh a cut. */
function tokensOf(chars: number): string {
  return `~${count(Math.round(chars / 400) * 100)} tokens`;
}

function sizeFinding(what: string, chars: number, budget: number, key: keyof ContextFilesConfig, fix: string, paths: readonly string[]): ContextFinding[] {
  if (chars <= budget) {
    return [];
  }
  const detail = `${what}: ${count(chars)} characters (${tokensOf(chars)}), over its budget of ${count(budget)} [contextFiles.${key}]; every call re-reads this text, so ${fix}`;
  return [{ kind: 'context-size', detail, budget: key, paths }];
}

/** What the context findings weigh: the files every call re-reads, and the lists the newest session's context holds. */
export type ContextInput = Pick<DoctorInput, 'contextFiles' | 'sessionLists'>;

function contextFindings({ contextFiles: { read, budgets } }: ContextInput): ContextFinding[] {
  const instructionFiles = read.claudeMd;
  const instructionChars = instructionFiles.reduce((sum, file) => sum + file.chars, 0);
  const instructionSizes = instructionFiles.map((file) => `${file.path} ${count(file.chars)}`).join(', ');
  const memory = read.memoryIndex;
  const skills = `skill listing (${read.skills.count} skills in ${read.skills.folders.join(', ')})`;
  return [
    ...sizeFinding(`CLAUDE.md files (${instructionSizes})`, instructionChars, budgets.maxClaudeMdChars, 'maxClaudeMdChars', 'move how-tos into skills and facts into memory files', instructionFiles.map((file) => file.path)),
    ...(memory === undefined
      ? []
      : sizeFinding(`memory index ${memory.path}`, memory.chars, budgets.maxMemoryIndexChars, 'maxMemoryIndexChars', 'keep one short line per memory and its detail in the memory file', [memory.path])),
    ...sizeFinding(skills, read.skills.chars, budgets.maxSkillListingChars, 'maxSkillListingChars', 'shorten descriptions or merge skills', read.skills.folders),
  ];
}

const SESSION_LIST_LABELS: Readonly<Record<SessionListKind, string>> = {
  skills: 'skills',
  tools: 'deferred tools',
  agents: 'agent types',
  instructions: 'MCP instructions',
};

/** The largest sources a list names; the rest are counted. */
const SESSION_LIST_TOP_SOURCES = 3;

function describeSessionList(list: SessionList): string {
  const top = list.sources.slice(0, SESSION_LIST_TOP_SOURCES).map((source) => `${source.name} ${count(source.chars)}`);
  const rest = list.sources.length - top.length;
  const sources = rest > 0 ? [...top, `+${rest} more`] : top;
  const breakdown = sources.length === 0 ? '' : ` (${sources.join(', ')})`;
  return `${SESSION_LIST_LABELS[list.kind]} ${list.count}, ${count(list.chars)}${breakdown}`;
}

function sessionListsFinding({ sessionLists, contextFiles: { budgets } }: ContextInput): ContextFinding[] {
  if (sessionLists === undefined) {
    return [];
  }
  const lists = sessionLists.lists.filter((list) => list.count > 0);
  const chars = lists.reduce((sum, list) => sum + list.chars, 0);
  const budget = budgets.maxSessionListsChars;
  if (chars <= budget) {
    return [];
  }
  const detail =
    `lists in the context of the newest session (${sessionLists.transcript}): ${count(chars)} characters (${tokensOf(chars)}), ` +
    `over its budget of ${count(budget)} [contextFiles.maxSessionListsChars]: ${lists.map(describeSessionList).join('; ')}; ` +
    'every call re-reads this text, so turn off unused claude.ai connectors and skills in claude.ai settings, and unused plugins with /plugin';
  return [{ kind: 'context-lists', detail, budget: 'maxSessionListsChars' }];
}

/**
 * The `context-size` and `context-lists` findings: text every call of a session on this machine re-reads, over its
 * `contextFiles` budget. That text is no one area's, so `check` prints them as warnings no session owns, which go to
 * the lead (src/cli/unowned.ts, T951), not only in `doctor`.
 */
export function contextSizeFindings(input: ContextInput): ContextFinding[] {
  return [...contextFindings(input), ...sessionListsFinding(input)];
}

function treeFindings({ tree, command }: DoctorInput): Finding[] {
  return [
    ...tree.problems.map((problem): Finding => ({ kind: problem.kind, detail: describeTreeProblem(problem, command) })),
    ...tree.clashes.map((clash): Finding => ({ kind: 'name-two-teams', detail: describeNameClash(clash, command) })),
    ...tree.sharedIds.map((shared): Finding => ({ kind: 'task-id-two-teams', detail: describeSharedId(shared, command) })),
  ];
}

/** One line on a task id registers that numbered apart before they joined one tree both hold (T7157). */
function describeSharedId({ id, teams }: SharedTaskId, command: string): string {
  const [first, ...others] = teams;
  const rest = others.join(', ');
  return (
    `${id} is a task of teams ${teams.join(', ')}, which numbered apart before they joined one tree: a bare ${id} reads ${first ?? ''}'s, ` +
    `so a wait on ${rest}'s reads the wrong task; add ${rest}'s again with \`${command} add\` for a new id, then \`${command} set ${id} --status dropped\` there`
  );
}

const OVERRIDE_FINDING = { effort: 'effort-env', model: 'model-env' } as const;

/**
 * A host variable (`routingOverrides`) set in doctor's own environment or in a settings file's `env` block that
 * overrides every effort or helper model a session or its caller picks, and a settings file whose block could not be
 * read. Only the overriding variables' values are printed. A host with no such variable gives no finding.
 */
function routingEnvFindings({ env, settingsEnv, routingOverrides }: DoctorInput): Finding[] {
  if (routingOverrides.length === 0) {
    return [];
  }
  const sources = [
    { where: 'the environment doctor runs in', env },
    ...settingsEnv.flatMap((settings) => (settings.kind === 'env' ? [{ where: `the env block of ${settings.path}`, env: settings.env }] : [])),
  ];
  const overrides = routingOverrides.flatMap(({ kind, variable, effect }) =>
    sources.flatMap(({ where, env: set }): Finding[] => {
      const value = set[variable]?.trim();
      return value ? [{ kind: OVERRIDE_FINDING[kind], detail: `${variable}=${value} is set in ${where}: ${effect(value)}; unset it there to let each choose its own` }] : [];
    }),
  );
  const names = routingOverrides.map(({ variable }) => variable).join(' or ');
  const unreadable = settingsEnv.flatMap((settings): Finding[] =>
    settings.kind === 'unreadable' ? [{ kind: 'settings-json', detail: `${settings.path} is not a JSON object, so doctor could not check its env block for ${names}` }] : [],
  );
  return [...overrides, ...unreadable];
}

/**
 * A session whose launch names a model the host does not run, which `open` refuses; else one that names a model but no
 * effort: it starts at that model's default effort, whatever the team meant. Each names the key to fix: the team's when
 * the model came from there.
 */
function launchFindings({ launches, roster }: DoctorInput): Finding[] {
  return launches.flatMap(({ id, launch, modelProblem, modelKey = `launch.${id}.model` }): Finding[] => {
    const name = roster.nameOf(id) ?? id;
    if (modelProblem !== undefined) {
      return [{ kind: 'launch-model', detail: `${name} (session ${id}) launches on model ${launch.model ?? ''}, which this host does not run (${modelProblem}): \`open\` refuses it until ${modelKey} is fixed in the team config` }];
    }
    if (isDefaultModel(launch.model) || launch.effort !== undefined) {
      return [];
    }
    const detail = `${name} (session ${id}) launches on model ${launch.model} with no effort, so it runs at that model's default effort (medium on Opus, Sonnet and Haiku 5.5): set ${modelKey.replace(/\.model$/u, '.effort')} in the team config`;
    return [{ kind: 'launch-effort', detail }];
  });
}

/** One finding while any settings file holds a wide allow rule off the keep-list, counted by class, never its text; `check` shows it the lead too. */
export function allowFindings(wide: WideAllow): AllowFinding[] {
  const detail = wideAllowText(wide);
  return detail === undefined ? [] : [{ kind: 'allow-wide', detail }];
}

/**
 * One finding while a secret deny line is in no file a session reads deny rules from, with the host's words for adding
 * the missing lines; `check` shows it the lead too. A file the AI CLI could not read counts as holding none, and is
 * named with its problem, and named on its own while every line is held elsewhere. None on a host that keeps no permission rule (`deny` undefined): there is no file to read.
 */
export function denyFindings(deny: SecretDeny | undefined): DenyFinding[] {
  if (deny === undefined) {
    return [];
  }
  const { files, lines, unreadableDropsAll, addTo, installAdds, howToAdd } = deny;
  const missing = missingDenyLines(files, lines, unreadableDropsAll, deny.effective);
  const unreadable = files.flatMap((settings) => (settings.kind === 'unreadable' ? [`${settings.path} (${settings.problem})`] : []));
  if (missing.length === 0) {
    return unreadable.length === 0 ? [] : [{ kind: 'deny-missing', detail: unreadableOnlyText(unreadable, unreadableDropsAll) }];
  }
  const read = files.flatMap((settings) => (settings.kind === 'deny' ? [settings.path] : []));
  const where = read.length === 0 ? 'no such file exists' : `read: ${read.join(', ')}`;
  const skipped = unreadable.length === 0 ? '' : `; unread: ${unreadable.join(', ')}`;
  const detail =
    `${missing.length} of ${lines.length} secret deny line(s) are in no file a session reads deny rules from (${where}${skipped}), ` +
    "so a hook's allow or the AI CLI's automatic approval can approve reading a credential file or printing the environment; a deny line beats both" +
    (installAdds ? ": `teamrig install --yes` adds the missing ones, or " : ", and teamrig install cannot add them to this AI CLI's file: ") +
    howToAdd(addTo, missing);
  return [{ kind: 'deny-missing', detail }];
}

/**
 * Every secret deny line is held, yet a rules file the AI CLI reads could not be read: the lines it held, or any it gets
 * later, do nothing until it reads again (and on an AI CLI where one unreadable file drops every file's rules, a deny
 * line added anywhere does nothing).
 */
function unreadableOnlyText(unreadable: readonly string[], unreadableDropsAll: boolean): string {
  const effect = unreadableDropsAll ? "the AI CLI drops every file's rules while one cannot be read" : "the AI CLI skips that file's rules";
  return `every secret deny line is held, but ${unreadable.length} rules file(s) could not be read (${unreadable.join(', ')}), so ${effect}: fix or remove the file`;
}

/** A configured project folder that is a file or nothing: `launch` refuses a tab's folder that is no folder (src/cli/commands/open.ts). */
function projectFindings({ projects, roster, command }: DoctorInput): Finding[] {
  return projects.flatMap(({ session, path, kind }): Finding[] => {
    if (kind === 'folder') {
      return [];
    }
    const key = session === undefined ? 'team.project' : `launch.${session}.project`;
    const who = session === undefined ? 'a session without its own folder' : `${roster.nameOf(session) ?? session} (session ${session})`;
    const what = kind === 'file' ? 'a file' : 'missing';
    const detail = `${key} names ${path}, which is ${what} on this machine, so a tab ${command} open starts for ${who} refuses to launch: create the folder or fix ${key} in the team config`;
    return [{ kind: 'project-missing', detail }];
  });
}

/**
 * A PowerShell history file no profile gates: PSReadLine saves each typed line to it, a credential in a URL too, where
 * any local process can read it. The fix is the user's own, as Claude Code refuses an agent's write to a profile.
 */
function shellHistoryFindings({ shellHistory: { history, profiles, gated } }: DoctorInput): Finding[] {
  if (history === undefined || gated) {
    return [];
  }
  const read = profiles.length === 0 ? 'none of the usual profile paths exists' : `profiles read: ${profiles.join(', ')}`;
  const detail =
    `PowerShell keeps each line typed in its console in ${history}, a credential in a URL too, and no profile sets -AddToHistoryHandler or -HistorySaveStyle SaveNothing (${read}): ` +
    "add the history handler from the teamrig guide (workflows: Use a secret by reference) to your profile ($PROFILE) yourself; Claude Code refuses an agent's write to it";
  return [{ kind: 'shell-history', detail }];
}

/** A page webhook that resolves to no URL: the page goes out only on a login expiry, so a broken one shows nowhere else. */
function pageFindings({ page, command }: DoctorInput): Finding[] {
  if (page === undefined) {
    return [];
  }
  const detail =
    `team ${page.team}'s alerts.${page.key} gives no page URL (${page.problem}), so an expired Claude login pages nobody: ` +
    `fix alerts.${page.key} or what it names, then run ${command} page test`;
  return [{ kind: 'page-webhook', detail }];
}

/**
 * The kit home's bin folder missing from the user's PATH: the CLI then runs only where a hook or a session names its
 * full path, never as `teamrig` in a terminal the user opens. On, a session start adds it; off, or in a kit home other
 * than the default one, only the user can.
 */
function cliPathFindings({ cliPath, command }: DoctorInput): Finding[] {
  if (cliPath.onPath) {
    return [];
  }
  const off = `${cliPath.folder} is not on the user's PATH (${cliPath.where})`;
  if (!cliPath.defaultHome) {
    const detail =
      `${off}, so \`${command}\` in a terminal you open does not run this kit home's launcher: a session start adds only the default ` +
      `kit home's folder; run this one by its full path, or add the folder to the PATH yourself, then open a new terminal`;
    return [{ kind: 'cli-path', detail }];
  }
  const missing = `${off}, so \`${command}\` is not found in a terminal you open`;
  const fix = cliPath.enabled
    ? `the next session start of the team adds it (cliOnPath.enabled); start one, then open a new terminal`
    : `cliOnPath.enabled is false, so no session start adds it: set it to true and start a session, or add the folder to the PATH yourself, then open a new terminal`;
  return [{ kind: 'cli-path', detail: `${missing}: ${fix}` }];
}

/**
 * A kit home others can read, or one teamrig cannot judge: it holds the register, the inboxes and `serve`'s token, so
 * `serve` refuses to start there. An open one names the lines that leave it to the user; they are the user's to run.
 */
function kitHomeFindings({ kitHome, command }: DoctorInput): Finding[] {
  if (kitHome.kind === 'private') {
    return [];
  }
  const fix =
    kitHome.kind === 'open'
      ? `run ${kitHome.fix.join(' && ')}`
      : `check who can read it yourself; ${command} serve refuses to start until teamrig can tell it is yours alone`;
  return [{ kind: 'kit-home-open', detail: `${privacyProblem(kitHome)}, and it holds the register, the inboxes and ${command} serve's token: ${fix}` }];
}

/**
 * No logon entry starts the restore while nobody ran `restore uninstall` (T6908): a restart of this machine brings no
 * session back, as on a machine a team was moved or imported to. The words are `check`'s RESTORE-MISSING line's.
 */
function restoreLogonFindings({ restoreLogon }: DoctorInput): Finding[] {
  if (restoreLogon === undefined || restoreLogon.present || restoreLogon.uninstalled) {
    return [];
  }
  return [{ kind: 'restore-missing', detail: restoreMissingDetail(restoreLogon.where) }];
}

/** Each session whose handover is past the warning size, named as the team knows it; the size note is the refresh's own. */
function handoverFindings({ handovers: { files, warnBytes }, roster }: DoctorInput): Finding[] {
  return files.flatMap(({ session, path, bytes }): Finding[] => {
    const warning = handoverSizeWarning(bytes, path, warnBytes);
    return warning === null ? [] : [{ kind: 'handover-long', detail: `${roster.nameOf(session) ?? session} (session ${session}): ${warning}` }];
  });
}

/**
 * Quiet hours whose action is `ask`: in them a helper launch raises a permission prompt (`helperGate`), which nobody
 * at the host answers at night, so the tab waits until someone does (T1983: 222 minutes on 11-04). `block` refuses
 * the launch with its reason and the tab goes on. The budget off lets every launch go, and quiet hours of no length
 * never start, so neither asks.
 */
function quietHoursFindings({ budget, now, zone }: DoctorInput): Finding[] {
  const quiet = budget.quietHours;
  const start = quiet === undefined ? undefined : utcMinuteOf(quiet.startUtc);
  if (!budget.enabled || quiet === undefined || quiet.action !== 'ask' || start === undefined) {
    return [];
  }
  const dayStart = now.getTime() - (now.getTime() % MS_PER_DAY);
  const span = quietSpanOf(quiet, dayStart + start * MS_PER_MINUTE);
  if (span === undefined) {
    return [];
  }
  const detail =
    `budget.quietHours.action is ask, so in the quiet hours (${zone.clockSpan(new Date(span.from), new Date(span.to))}) a helper launch waits on a permission prompt ` +
    'nobody at the host answers, and its tab stalls until someone does: set budget.quietHours.action to block, which refuses the launch with its reason and lets the tab go on';
  return [{ kind: 'quiet-ask', detail }];
}

/**
 * The team's health checks: names that find the wrong session or none, a damaged rename log,
 * inboxes nobody reads, rules too long to show, a lead's start past the cap or with a rules file cut to a pointer, text every call re-reads over its budget (files, and the lists the newest
 * session holds), a broken tree of teams or a session name two teams use, a variable that overrides every model or effort
 * choice, a launch with a model but no effort, local allow rules that approve a whole tool or program or hold a credential,
 * quiet hours that ask before a helper launch nobody answers at night, secret deny lines no settings file holds, a configured project folder that is no folder here, a PowerShell history no profile keeps credentials out of, a page webhook that gives no URL, a teamrig bin folder off the user's PATH, a kit home others can read, no logon entry starting the restore, and a handover past its warning size.
 * It reads only; every fix is the user's.
 */
export function doctorFindings(input: DoctorInput): Finding[] {
  return [
    ...input.requirements.map((problem): Finding => ({ kind: 'requirement', detail: describeRequirement(problem, { command: input.command, host: input.host }) })),
    ...nameFindings(input),
    ...configFindings(input),
    ...renameLogFindings(input),
    ...inboxFindings(input),
    ...rulesFindings(input),
    ...leadStartFindings(input),
    ...contextSizeFindings(input),
    ...treeFindings(input),
    ...routingEnvFindings(input),
    ...launchFindings(input),
    ...allowFindings(input.wideAllow),
    ...quietHoursFindings(input),
    ...denyFindings(input.settingsDeny),
    ...input.autoModeInstall.map((detail): Finding => ({ kind: 'automode-install', detail })),
    ...projectFindings(input),
    ...shellHistoryFindings(input),
    ...pageFindings(input),
    ...cliPathFindings(input),
    ...kitHomeFindings(input),
    ...restoreLogonFindings(input),
    ...handoverFindings(input),
  ];
}

export function formatFinding(finding: Finding): string {
  return `WARN ${finding.kind} ${finding.detail}`;
}

import type { Check } from './reader.ts';
import {
  EFFORT_LEVELS,
  isEffortLevel,
  isLaunchSandbox,
  isTerminalChoice,
  LAUNCH_SANDBOXES,
  TERMINALS,
  type KitConfig,
  type LaunchConfig,
  type LaunchRestriction,
  type TerminalChoice,
} from './types.ts';

/**
 * The team config's word that leaves the model to the host: a launch passes no model for it. It is teamrig's own
 * keyword, the same on every host, so a config means one thing wherever it runs.
 */
export const DEFAULT_MODEL_ALIAS = 'default';

/**
 * The shape of a model name any host could take: an alias or a full id, with a provider or date part and an optional
 * bracketed window suffix such as `[1m]`. Which names a host really runs is its models port's `problemOf`, asked
 * where a name is used (hire, open, doctor), so a team config loads on every host.
 */
export const MODEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@:/-]*(?:\[[a-z0-9]+\])?$/;
export const MODEL_NAME_MAX_LENGTH = 100;

export const isModel: Check<string> = (model) =>
  model.length <= MODEL_NAME_MAX_LENGTH && MODEL_NAME_PATTERN.test(model)
    ? undefined
    : `expected a model name: a letter or digit, then letters, digits or . _ @ : / -, at most ${MODEL_NAME_MAX_LENGTH} characters`;

export const isEffort: Check<string> = (effort) => (isEffortLevel(effort) ? undefined : `expected one of ${EFFORT_LEVELS.join(', ')}`);

export const isTerminalName: Check<string> = (terminal) => (isTerminalChoice(terminal) ? undefined : `expected one of ${TERMINALS.join(', ')}`);

export const isSandboxName: Check<string> = (sandbox) => (isLaunchSandbox(sandbox) ? undefined : `expected one of ${LAUNCH_SANDBOXES.join(', ')}`);

/**
 * The shape of an approval word: lowercase letters and hyphens, as hosts spell theirs (Codex CLI's `on-request`).
 * Which words a host passes is its launcher's to say, asked at start, so a team config loads on every host.
 */
export const APPROVAL_WORD_PATTERN = /^[a-z][a-z-]{0,39}$/;

export const isApprovalWord: Check<string> = (approval) =>
  APPROVAL_WORD_PATTERN.test(approval) ? undefined : 'expected a word of lowercase letters and hyphens, such as on-request, at most 40 characters';

/**
 * The restriction session `id` starts under: each part from its own `open.restriction.sessions` entry, else the
 * team's; a part neither sets stays the host's own. Every start reads it (open, a restart, a reopen), so a session
 * comes back under the restriction it was opened with.
 */
export function restrictionOf(config: KitConfig, id: string): LaunchRestriction {
  const { restriction } = config.open;
  // By its own keys only, so an id such as `constructor` never reads the object's prototype.
  const own = Object.entries(restriction.sessions).find(([key]) => key === id)?.[1] ?? {};
  const sandbox = own.sandbox ?? restriction.sandbox;
  const approval = own.approval ?? restriction.approval;
  const network = own.network ?? restriction.network;
  return { ...(sandbox === undefined ? {} : { sandbox }), ...(approval === undefined ? {} : { approval }), ...(network === undefined ? {} : { network }) };
}

/**
 * What the team config itself sets for the session (`launch.<id>`), without any default: the restore reopens a
 * session on an effort set here, and on the level it last ran at otherwise (T2440).
 */
export function ownLaunchOf(config: KitConfig, id: string): LaunchConfig {
  // By its own keys only, so an id such as `constructor` never reads the object's prototype.
  return Object.entries(config.launch).find(([key]) => key === id)?.[1] ?? {};
}

/** The team's default model and effort (`open.model`, `open.effort`), each only when it is set. */
export function teamLaunchOf({ open }: Pick<KitConfig, 'open'>): Pick<LaunchConfig, 'model' | 'effort'> {
  return { ...(open.model === undefined ? {} : { model: open.model }), ...(open.effort === undefined ? {} : { effort: open.effort }) };
}

/**
 * The model and effort a session starts on, each key on its own: its `launch` entry's, else the team's
 * (`teamLaunchOf`), else for the lead `leadDefault` (the host's lead default, src/cli/host.ts `leadLaunchOf`). A key
 * none sets is left to the host. An entry's model `default` counts as set, so a session on another AI CLI than the
 * rest keeps its host's own model.
 */
export function launchOf(config: KitConfig, id: string, leadDefault: LaunchConfig): LaunchConfig {
  return { ...(config.roles.lead === id ? leadDefault : {}), ...teamLaunchOf(config), ...ownLaunchOf(config, id) };
}

/** The config key a session's model comes from, for a line that says which one to fix. */
export function launchModelKey(config: KitConfig, id: string): string {
  return ownLaunchOf(config, id).model === undefined && config.open.model !== undefined ? 'open.model' : `launch.${id}.model`;
}

/**
 * The terminal a session opens in when no `--terminal` names one: its own `launch.<id>.terminal`, else the team's
 * `open.terminal`. Every path that opens or reopens a session reads it (open, a refresh restart, the idle pass's
 * reopen, a meeting's, a restore after a reboot), so a session that opted in to headless comes back headless.
 */
export function terminalOf(config: KitConfig, id: string): TerminalChoice {
  return ownLaunchOf(config, id).terminal ?? config.open.terminal;
}

/** Where a session opens: a terminal teamrig drives itself, or the outside host named, which then wins over it. */
export interface SessionTerminal {
  readonly terminal: TerminalChoice;
  readonly terminalHost: string | undefined;
}

/**
 * Where session `id` opens: the terminal `asked` for (`--terminal`), else its own `launch.<id>.terminal`, else the
 * outside host the team's `open.terminalHost` names, else the team's `open.terminal`. The one place that says which wins.
 */
export function sessionTerminalOf(config: KitConfig, id: string, asked?: TerminalChoice): SessionTerminal {
  const named = asked ?? ownLaunchOf(config, id).terminal;
  return named === undefined ? { terminal: config.open.terminal, terminalHost: config.open.terminalHost } : { terminal: named, terminalHost: undefined };
}

/** What a launch takes from the host it runs on (src/cli/host.ts `launchHostOf`). */
export interface LaunchHost {
  /** The lead's start under each key its `launch` entry and the team leave unset, as `launchOf` takes it. */
  readonly leadDefault: LaunchConfig;
  /** Why the host would not run a model name, or undefined when it would; a host that knows no models takes any. */
  readonly modelProblem: Check<string>;
}

/**
 * Why a launch's model will not run on the host, or undefined: a name of the right shape the host refuses, such as
 * another provider's model. The default model is the host's own, so it always runs.
 */
export function launchModelProblem(launch: LaunchConfig, host: Pick<LaunchHost, 'modelProblem'>): string | undefined {
  return isDefaultModel(launch.model) ? undefined : host.modelProblem(launch.model);
}

/** True when the settings leave the model to the host. */
export function isDefaultModel(model: string | undefined): model is typeof DEFAULT_MODEL_ALIAS | undefined {
  return model === undefined || model === DEFAULT_MODEL_ALIAS;
}

/** The settings in words, such as "model best at xhigh effort", for the lines a person reads. */
export function describeLaunch(settings: LaunchConfig): string {
  const { model, effort } = settings;
  if (isDefaultModel(model)) {
    return effort === undefined ? 'the default model and effort' : `the default model at ${effort} effort`;
  }
  return `model ${model} at ${effort ?? 'the default'} effort`;
}

/**
 * The restriction in words for the Starting line, such as ", under sandbox read-only and approval never"; empty when
 * it sets neither part, as the host's own config then holds.
 */
export function describeRestriction(restriction: LaunchRestriction): string {
  const parts = [
    ...(restriction.sandbox === undefined ? [] : [`sandbox ${restriction.sandbox}`]),
    ...(restriction.approval === undefined ? [] : [`approval ${restriction.approval}`]),
  ];
  return parts.length === 0 ? '' : `, under ${parts.join(' and ')}`;
}

import { CONNECTOR_OFF_PREFIX, ENV, type Env } from './home.ts';

/**
 * Variables that hold a credential by their name: GitHub and npm tokens, and cloud and AI provider keys. A program
 * teamrig starts for the team (a queued or tested command, a config-named hook, `refresh.endCommand`, a session) gets
 * none of them unless the owner names it in `delivery.passEnv`, so a credential reaches only the programs that need it.
 */
export const CREDENTIAL_VARIABLES: readonly string[] = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'NPM_TOKEN',
  'NODE_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'SLACK_TOKEN',
  'SLACK_BOT_TOKEN',
  'STRIPE_SECRET_KEY',
];

/** The names in upper case: variable names compare without case, as Windows reads them. */
function upperCased(names: readonly string[]): ReadonlySet<string> {
  return new Set(names.map((name) => name.toUpperCase()));
}

/**
 * The name endings that mark a credential however a tool names it (a package registry's token, a database password, a
 * service's key), compared on the upper-case name. A fixed list misses every credential it does not name, so the
 * programs that run the team's code drop these too. Each ending is whole: `MAX_OUTPUT_TOKENS` or `KEYBOARD` is kept.
 */
export const CREDENTIAL_NAME_ENDINGS: readonly string[] = [
  'TOKEN',
  'SECRET',
  'PASSWORD',
  'PASSWD',
  'API_KEY',
  'APIKEY',
  'PRIVATE_KEY',
  'ACCESS_KEY',
  'SECRET_KEY',
  'CREDENTIALS',
];

/** Whether an upper-case variable name ends in one of the credential endings. */
function hasCredentialEnding(upper: string): boolean {
  return CREDENTIAL_NAME_ENDINGS.some((ending) => upper.endsWith(ending));
}

/** `env` without the variables `drop` picks, but those `pass` names; names compare without case, as Windows reads them. */
function without(env: Env, pass: readonly string[], drop: (upper: string) => boolean): Env {
  const kept = upperCased(pass);
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      const upper = name.toUpperCase();
      return kept.has(upper) || !drop(upper);
    }),
  );
}

/**
 * `env` without the credential variables, by the list or by a credential ending of their name, but those `pass` names:
 * the environment of a program that runs the team's code (a queued or tested command, a hook, `refresh.endCommand`),
 * which needs no credential the owner did not name. Names compare without case, so `gh_token` is left out as well and
 * a `pass` entry in any case keeps its variable. `hidden`, the variables the team's terminal hosts keep a secret in
 * (core/secret-env.ts), are left out the same way; every caller says which they are, so none forgets them.
 */
export function withoutCredentials(env: Env, pass: readonly string[], hidden: readonly string[]): Env {
  const hosts = upperCased(hidden);
  return without(env, pass, (upper) => CREDENTIAL_VARIABLES.includes(upper) || hasCredentialEnding(upper) || hosts.has(upper));
}

/**
 * `env` without only the listed credential variables, but those `pass` names: a team session's environment. A session
 * is the host's program, whose own tools and MCP servers may need a key of the user's under any name, so only the list
 * goes.
 */
export function withoutListedCredentials(env: Env, pass: readonly string[]): Env {
  return without(env, pass, (upper) => CREDENTIAL_VARIABLES.includes(upper));
}

/** The names `withoutCredentials` leaves out of `env`, sorted, for a run's log to say what its program did not get. */
export function heldBackCredentials(env: Env, pass: readonly string[], hidden: readonly string[]): readonly string[] {
  const kept = new Set(Object.keys(withoutCredentials(env, pass, hidden)));
  return Object.keys(env)
    .filter((name) => !kept.has(name))
    .sort();
}

/**
 * The variables a parked queue step keeps on disk (T4093): where programs and temp folders are, the user and machine
 * names, the locale, and Node's output settings. An allow-list, so a secret under a name no list knows never lands in
 * a file; every other variable the step gets comes from the dispatcher's environment in memory (`dispatchedEnvOf`).
 * A parked file is read back as the step's environment, so no name that chooses what code runs is on it (T7104): not
 * Node's (`NODE_OPTIONS`, `NODE_PATH`), not the shell npm runs scripts with (`COMSPEC`, `SHELL`), not the home,
 * config or system folders (a moved home makes npm and git read other config files, which run code), not `PATHEXT`.
 * Dispatcher and parker are the same OS user, so the step gets the dispatcher's own values of these. `PATH` stays
 * although it also chooses programs: it truly differs per session (a venv, a host's shell), the accepted residual,
 * and the file and shell guards refuse a write to the parked folder.
 */
export const PARKED_VARIABLES: readonly string[] = [
  'PATH',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USERNAME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TZ',
  'NODE_ENV',
  'NO_COLOR',
  'FORCE_COLOR',
];

/** teamrig's own variables, by their prefix: the dispatcher's are left out of a parked step but for `ENV.home`. */
export const TEAMRIG_VARIABLE_PREFIX = 'TEAMRIG_';

function isTeamrigVariable(name: string): boolean {
  return name.toUpperCase().startsWith(TEAMRIG_VARIABLE_PREFIX);
}

/**
 * The teamrig variables a parked step keeps from its parker, a named list and not the prefix (T7104): who runs it (the
 * session, the team, the launched session), the host lock it runs under, and its time scale. `ENV.home` is not on it:
 * it moves the kit home, whose team config names commands to run, and every parker a dispatcher serves had the
 * dispatcher's own home (the dispatcher reads parked files from it), so the step gets the dispatcher's. Nor is a
 * connector's off switch: a setting of the machine, so the step gets the dispatcher's (`dispatchedEnvOf`).
 */
export const PARKED_TEAMRIG_VARIABLES: readonly string[] = [ENV.session, ENV.team, ENV.launched, ENV.hostLock, ENV.timeScale];

/**
 * The teamrig variables a parked step takes from its dispatcher: the kit home and every connector's off switch, its
 * `TEAMRIG_CONNECTOR_<ID>` or an older one a connector declares (`olderOffSwitches`, upper case), the machine's settings,
 * which parker and dispatcher share. Every other teamrig variable of the dispatcher's marks its own session or step (a
 * merge's head, a proof's key), so none reaches another session's step.
 */
function isMachineTeamrigVariable(upper: string, olderOffSwitches: ReadonlySet<string>): boolean {
  return upper === ENV.home || upper.startsWith(CONNECTOR_OFF_PREFIX) || olderOffSwitches.has(upper);
}

/**
 * What of `env` a parked step writes to disk: the `PARKED_VARIABLES`, the `PARKED_TEAMRIG_VARIABLES` and `parkedSession`, names
 * compared without case. `parkedSession` is the parker's session variables its host lets a parked step keep (the host
 * port's `childEnv.parked`, with every mark of an agent's run), so a nested `teamrig` in the step still resolves the
 * parker's tab and is still told an agent runs it. What is kept lands in a file, so a credential variable is never
 * kept, whatever a host names.
 */
export function parkedEnvOf(env: Env, parkedSession: readonly string[]): Env {
  const session = upperCased(parkedSession);
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      const upper = name.toUpperCase();
      return PARKED_TEAMRIG_VARIABLES.includes(upper) || PARKED_VARIABLES.includes(upper) || (session.has(upper) && !CREDENTIAL_VARIABLES.includes(upper) && !hasCredentialEnding(upper));
    }),
  );
}

/**
 * `env` without teamrig's own variables and `hostSession`, the variables a host sets for a session (the host port's
 * `childEnv.session`), names compared without case: nothing left in it names a session, so a check run with it binds
 * to none (T4265).
 */
export function withoutSessionVariables(env: Env, hostSession: readonly string[]): Env {
  const session = upperCased(hostSession);
  return Object.fromEntries(Object.entries(env).filter(([name]) => !isTeamrigVariable(name) && !session.has(name.toUpperCase())));
}

/**
 * The host variables a new tab or session must not inherit of its opener's: `session`, what a host sets for a
 * session's own tools (the host port's `childEnv.session`), and `toolOutput`, what it sets for them only so they print
 * plain text (`childEnv.toolOutput`).
 */
export interface HostVariables {
  readonly session: readonly string[];
  readonly toolOutput?: readonly string[];
}

/**
 * The environment a new tab or session gets of its opener's `env`: without `host.session`, so it is not taken for the
 * opener's session, and, when `env` held one of those (a host's tool ran the opener), without `host.toolOutput`, so
 * its AI CLI draws in color (T7479). Outside a host session a `toolOutput` name is the person's own and stays. Names
 * compare without case, as Windows reads them.
 */
export function launchEnvOf(env: Env, host: HostVariables): Env {
  const session = upperCased(host.session);
  const fromTool = Object.keys(env).some((name) => session.has(name.toUpperCase()));
  const dropped = fromTool ? new Set([...session, ...upperCased(host.toolOutput ?? [])]) : session;
  return Object.fromEntries(Object.entries(env).filter(([name]) => !dropped.has(name.toUpperCase())));
}

/**
 * The environment a parked step runs with: the dispatcher's, held in memory, with the step's parked variables over it.
 * The dispatcher's teamrig variables but the machine's (its kit home, the one a parker had too, and the connectors' off
 * switches, `olderOffSwitches` those the connectors declare beside `TEAMRIG_CONNECTOR_<ID>`) and `hostSession`, the
 * variables a host sets for a session's own tools (the host
 * port's `childEnv.session`), are left out, so the step is never read as the session that started the dispatcher and
 * never holds what the host keeps for that session alone, such as a messaging socket or its token; its credentials
 * stay, and the step's `delivery.passEnv` then keeps only those its team lets through, as for any queued step.
 * The parked variables are read through the same allow-list they were written with (`parkedEnvOf`, `hostParked` the
 * host port's `childEnv.parked`), so a parked file names no variable a parker could not have kept (T7104).
 * Dispatcher and parker are the same OS user on the same host.
 */
export function dispatchedEnvOf(dispatcher: Env, parkedFile: Env, hostSession: readonly string[], hostParked: readonly string[], olderOffSwitches: readonly string[]): Env {
  const parked = parkedEnvOf(parkedFile, hostParked);
  const session = upperCased(hostSession);
  const machine = upperCased(olderOffSwitches);
  const parkedNames = upperCased(Object.keys(parked));
  const base = Object.entries(dispatcher).filter(([name]) => {
    const upper = name.toUpperCase();
    return (isMachineTeamrigVariable(upper, machine) || !isTeamrigVariable(name)) && !session.has(upper) && !parkedNames.has(upper);
  });
  return { ...Object.fromEntries(base), ...parked };
}

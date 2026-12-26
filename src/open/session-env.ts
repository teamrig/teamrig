import { launchEnvOf, withoutListedCredentials, type HostVariables } from '../core/child-env.ts';
import { ENV, type Env } from '../core/home.ts';
import { envKey, pathList } from '../core/path-search.ts';

/** Whether a PATH folder is a plugin install's `bin` folder in the host's cache (the host's plugin port answers). */
export type CacheBinTest = (folder: string) => boolean;

/** Variables that make Claude Code a teamrig session: its id, its team, and what runs it, `launch` or a driver with no tab. */
const TEAMRIG_SESSION_VARIABLES: readonly string[] = [ENV.session, ENV.team, ENV.launched, ENV.headless];

/** `env` without the variables `names` lists, names compared without case, as Windows reads them. */
function withoutVariables(env: Env, names: readonly string[]): Env {
  const left = new Set(names.map((name) => name.toUpperCase()));
  return Object.fromEntries(Object.entries(env).filter(([name]) => !left.has(name.toUpperCase())));
}

/**
 * PATH without the host's plugin `bin` folders (isCacheBin). The opener's PATH holds those of the plugin versions its
 * own session started with. Claude Code adds a session's own at the end of its Bash tool's PATH, and adds them again
 * after a plugin update and /reload-plugins, so an inherited one would sit ahead of them and keep every Bash call in
 * the new session on the opener's version for the life of its process (T494). Every other entry stays as it was.
 */
function withoutPluginBins(env: Env, platform: NodeJS.Platform, isCacheBin: CacheBinTest): Env {
  const key = envKey(env, 'PATH', platform);
  const value = key === undefined ? undefined : env[key];
  if (key === undefined || value === undefined) {
    return env;
  }
  const delimiter = platform === 'win32' ? ';' : ':';
  // pathList reads one entry the way a PATH search does (trimmed, unquoted); the kept entries keep their own spelling.
  const kept = value.split(delimiter).filter((entry) => !pathList(entry, delimiter).some(isCacheBin));
  return { ...env, [key]: kept.join(delimiter) };
}

export interface SessionIdentity {
  readonly id: string;
  readonly team: string;
  /** The kit home of the session that opened this one, when it was not the default. */
  readonly home: string | undefined;
}

/**
 * The environment a session starts in: the session and team set, so every hook and `teamrig` command in it knows who
 * it is, and the opener's own plugin `bin` folders and `host` variables left out (`launchEnvOf`): those a host sets
 * for a session's own tools (the host port's `childEnv.session`), which would make the new session look nested in the
 * opener's and let it reach what the host keeps for that one, and, from a tool run, those that keep its output plain
 * (`childEnv.toolOutput`), which would draw the new session without color (T7479). An opener with no tab leaves its mark
 * out too (`ENV.headless`): only what starts a session with no tab sets it.
 */
export function sessionEnv(env: Env, identity: SessionIdentity, platform: NodeJS.Platform, isCacheBin: CacheBinTest, host: HostVariables): Env {
  return {
    ...withoutVariables(launchEnvOf(withoutPluginBins(env, platform, isCacheBin), host), [ENV.headless]),
    [ENV.session]: identity.id,
    [ENV.team]: identity.team,
    ...(identity.home === undefined ? {} : { [ENV.home]: identity.home }),
  };
}

/**
 * A team session's environment without the credential variables (core/child-env.ts), but `login`, the host's own
 * (the host port's `childEnv.login`), as the session is the host's program, and those `pass` (`delivery.passEnv`)
 * names: the session's tools run the team's code. A session outside any team (plainSessionEnv) keeps its environment,
 * as no team config names what it needs.
 */
export function sessionCredentialFree(env: Env, pass: readonly string[], login: readonly string[]): Env {
  return withoutListedCredentials(env, [...login, ...pass]);
}

/**
 * The environment a session outside any team resumes in: neither the opener's `host` variables (as for sessionEnv)
 * nor its teamrig session, so the resumed session is not taken for the opener, nor its plugin `bin` folders; the kit
 * home set when it is not the default.
 */
export function plainSessionEnv(env: Env, home: string | undefined, platform: NodeJS.Platform, isCacheBin: CacheBinTest, host: HostVariables): Env {
  return {
    ...withoutVariables(launchEnvOf(withoutPluginBins(env, platform, isCacheBin), host), TEAMRIG_SESSION_VARIABLES),
    ...(home === undefined ? {} : { [ENV.home]: home }),
  };
}

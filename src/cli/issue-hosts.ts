import { loadConnector, type Load } from '../composition/loader.ts';
import type { KitConfig } from '../config/types.ts';
import type { SecretScanner } from '../core/secrets.ts';
import type { CodeHost, HostKind, Tracker } from '../issues/host.ts';
import { heldCodeHost } from '../outside-text/held-code-host.ts';
import { heldTracker } from '../outside-text/held-tracker.ts';
import type { ConnectorAdapter, ConnectorPorts, JsonRecord, RefCodec } from '../plugin-api/index.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';

/** The two ports a command reaches a host through: where its issues live, and where its pull requests and files do. */
export interface Hosts {
  readonly tracker: Tracker;
  readonly codeHost: CodeHost;
}

/** Loads the connector of an id, or says why it is refused (composition/loader.ts). */
export type ConnectorLoader = (id: string) => Promise<Load<ConnectorAdapter>>;

/** The team's `connectors` map (config/types.ts): each connector's own section, by the connector's id. */
export type ConnectorSections = KitConfig['connectors'];

/**
 * A connector's section of the team's map: the one written under its id, else an empty one, which the connector reads
 * as its defaults. Only a section the team wrote counts, as an id may be a word every object answers to, such as
 * `constructor`.
 */
export function sectionOf(sections: ConnectorSections, id: string): JsonRecord {
  return (Object.hasOwn(sections, id) ? sections[id] : undefined) ?? {};
}

/**
 * What of the team a connector is built for: the team's name, which a stamped post's hidden marker names (#3673);
 * `stamp`, whether each text posted ends with the made-with-teamrig footer; and `sections`, the team's `connectors` map.
 */
export interface ConnectorTeam {
  readonly name: string;
  readonly stamp: boolean;
  readonly sections: ConnectorSections;
}

/** The connector team of the team `name` under `config`: its posts stamped as its github.stamp says. */
export function connectorTeamOf(name: string, config: Pick<KitConfig, 'github' | 'connectors'>): ConnectorTeam {
  return { name, stamp: config.github.stamp, sections: config.connectors };
}

/** What of a CLI run a host is built from: the runner of a connector's tool, the HTTP client, the saved secrets and the environment. */
export type HostRuntime = Pick<CliRuntime, 'run' | 'http' | 'credentials' | 'env'>;

/**
 * A host's connector gave no host. The adapters ship with teamrig, so this is teamrig's own fault and never
 * something the caller asked wrongly: it ends the command as a failure, not a refusal.
 */
export class HostAdapterError extends Error {
  override readonly name = 'HostAdapterError';

  constructor(kind: string, reasons: readonly string[]) {
    super(`the ${kind} connector gave no host: ${reasons.join('; ')}`);
  }
}

/**
 * The tracker and the code host of a host kind (issues/host.ts), built by the connector whose id the kind
 * is: the one place the CLI reaches a host's code, and it names none. A command asks once per run and keeps the
 * answer, so the run reads each owner's saved key once. `team` says whether and as which team each text posted is
 * stamped (ConnectorTeam), and holds the team's `connectors` map: the adapter reads and checks the section under its
 * own id, an empty one (its defaults) when the team wrote none, and a key it refuses ends the command
 * as a refusal naming the key's path in the team config.
 *
 * The adapter is handed the run's program runner as it is, held to the two connector limits (plugin-api/connector.ts);
 * which program it runs, and with which arguments, is the adapter's own rule to keep. Both ports are asked of the
 * adapter: a command that only reads or writes issues asks trackerOf instead, so a tracker with no code host serves it.
 */
export async function hostsOf(
  kind: HostKind,
  runtime: HostRuntime,
  scanner: SecretScanner,
  team: ConnectorTeam,
  load: ConnectorLoader = loadConnector,
): Promise<Hosts> {
  const { tracker, codeHost } = await connectorPortsOf(kind, runtime, scanner, team, load);
  if (tracker === undefined || codeHost === undefined) {
    throw new HostAdapterError(kind, [...(tracker === undefined ? ['it builds no tracker'] : []), ...(codeHost === undefined ? ['it builds no code host'] : [])]);
  }
  return { tracker, codeHost };
}

/**
 * The tracker alone of the connector `id`, built as hostsOf builds both ports: for a command that only reads or writes
 * issues, so a connector that is a tracker and no code host (Jira) serves it. An adapter that builds no tracker fails
 * the command, as for hostsOf.
 */
export async function trackerOf(
  id: string,
  runtime: HostRuntime,
  scanner: SecretScanner,
  team: ConnectorTeam,
  load: ConnectorLoader = loadConnector,
): Promise<Tracker> {
  const { tracker } = await connectorPortsOf(id, runtime, scanner, team, load);
  if (tracker === undefined) {
    throw new HostAdapterError(id, ['it builds no tracker']);
  }
  return tracker;
}

/** What an import of a tracker other than GitHub reads it through: the tracker, the places its config names, and its refs. */
export interface TrackerPorts {
  readonly tracker: Tracker;
  readonly targets: readonly string[];
  readonly refs: RefCodec;
}

/**
 * The tracker of the connector `id` with the places its section names and its issue refs, built as trackerOf builds
 * the tracker: for the import of a tracker whose refs and places core does not know (Jira). An adapter that builds no
 * tracker or gives no refs fails the command, as for hostsOf; one that names no place gives an empty list.
 */
export async function trackerPortsOf(
  id: string,
  runtime: HostRuntime,
  scanner: SecretScanner,
  team: ConnectorTeam,
  load: ConnectorLoader = loadConnector,
): Promise<TrackerPorts> {
  const { tracker, targets, refs } = await connectorPortsOf(id, runtime, scanner, team, load);
  if (tracker === undefined || refs === undefined) {
    throw new HostAdapterError(id, [...(tracker === undefined ? ['it builds no tracker'] : []), ...(refs === undefined ? ['it gives no issue refs'] : [])]);
  }
  return { tracker, targets: targets ?? [], refs };
}

/**
 * The ports the adapter of `id` builds from its section of the team config, whichever they are: the shared step of
 * hostsOf, trackerOf and trackerPortsOf, and what an address is routed to (address-route.ts). Its tracker and its code
 * host are given with their text reads checked (outside-text/held-tracker.ts, held-code-host.ts), so no command can
 * reach one that is not.
 */
export async function connectorPortsOf(
  id: string,
  runtime: HostRuntime,
  scanner: SecretScanner,
  team: ConnectorTeam,
  load: ConnectorLoader,
): Promise<ConnectorPorts> {
  const loaded = await load(id);
  if (loaded.kind === 'refused') {
    throw new HostAdapterError(id, loaded.notices);
  }
  const problems: string[] = [];
  const build = loaded.value.configure(sectionOf(team.sections, id), (key, problem) => problems.push(`connectors.${id}.${key} ${problem}`));
  if (problems.length > 0) {
    throw new RefusedError(problems.join('; '));
  }
  const ports = build({
    run: runtime.run,
    http: runtime.http,
    credentials: runtime.credentials,
    env: runtime.env,
    scanner,
    stamp: team.stamp,
    team: team.name,
  });
  const { tracker, codeHost } = ports;
  return {
    ...ports,
    ...(tracker === undefined ? {} : { tracker: heldTracker(tracker) }),
    ...(codeHost === undefined ? {} : { codeHost: heldCodeHost(codeHost) }),
  };
}

/** The repositories to read: every one of `github.repos`, or the one `--repo` names, which must be among them. */
export function reposOf(repos: readonly string[], asked: string | undefined): readonly string[] {
  if (asked === undefined) {
    return repos;
  }
  const repo = asked.trim().toLowerCase();
  if (!repos.includes(repo)) {
    throw new RefusedError(`--repo ${asked} is not one of github.repos (${repos.join(', ')})`);
  }
  return [repo];
}

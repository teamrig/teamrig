import type { CredentialStore } from '../core/credentials.ts';
import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import { CONNECTOR_OFF_PREFIX, ENV, type Env } from '../core/home.ts';
import { isHostName } from '../core/host-label.ts';
import type { HttpClient } from '../core/http.ts';
import type { ProgramRunner } from '../core/program-runner.ts';
import type { SecretScanner } from '../core/secrets.ts';
import { featuresOf, isConnectorKind, type ConnectorKind } from '../features/registry.ts';
import type { CodeHost, IssueTarget, Tracker } from '../issues/host.ts';
import { MAX_LEVEL_LABEL, NAMED_LEVELS, isLevelNames, type LevelNames } from '../register/level-names.ts';
import { hostLimitedHttp, ownKeyCredentials, type ChatDeps, type ChatPort } from './chat.ts';
import { adapterEntry, declarationProblems, type AdapterDeclaration } from './declaration.ts';
import { OUTBOUND_KINDS, type OutboundKind } from './outbound.ts';
import { oneKey, socialHttp, socialReachOf, unboundSocialPort, type SocialDeps, type SocialHosts, type SocialPort, type SocialReach } from './social.ts';
import { isSupport } from './support.ts';

/** What the adapter of an outside tool says of itself. */
export interface ConnectorDeclaration extends AdapterDeclaration<'connector'> {
  /** What the tool is to a team. A feature of a kind not listed here is unsupported in the manifest. */
  readonly kinds: readonly ConnectorKind[];
  /** What a task's ref to one of the tool's items starts with (`gh:`). */
  readonly refPrefix: string;
  /**
   * The keys of the connector's section of the team config (`connectors.<id>`), each in camelCase beside one line on
   * what it holds; empty for a connector that reads none. A key of the section not listed here is reported.
   */
  readonly configKeys: Readonly<Record<string, string>>;
  /**
   * What the tracker calls each level of work (goal, feature, task, subtask), as a label for one item and for several:
   * a team whose `levels.names` is `auto` prints them when this is the one tracker it uses that names its levels.
   * Left out, the team sees teamrig's default set. Labels only: commands and fields keep the neutral words.
   */
  readonly levelNames?: LevelNames;
  /**
   * The hosts a chat connector's https client may reach (`api.telegram.org`), in lower case: with the `chat` kind,
   * and only with it. A request to any other host fails unsent (#2473 review C2).
   */
  readonly chatHosts?: readonly string[];
  /**
   * The hosts a social connector's https client may reach, as `chatHosts`, or the one key of `configKeys` that names
   * its host (`{ configKey: 'instance' }`), for a network each team picks its own server of: with the `social` kind,
   * and only with it (#3933).
   */
  readonly socialHosts?: SocialHosts;
  /**
   * The variables that turned the connector off on a machine before every connector had `TEAMRIG_CONNECTOR_<ID>`,
   * each `TEAMRIG_` and upper case: set to `off`, each still does, and a queued step takes it from the machine as it
   * takes that one (T7104). Left out, none.
   */
  readonly olderOffSwitches?: readonly string[];
}

/**
 * How long one run of a connector's tool may take before the runner it is handed stops it: a page of a hundred
 * issues takes seconds. A connector reads it to say, in a failure line, how long its tool got.
 */
export const CONNECTOR_RUN_TIMEOUT_MS = 60_000;

/**
 * The bytes one run of a connector's tool may print, stdout and stderr together, before that runner stops it and
 * rejects with ProgramOutputCapError. The largest answer teamrig asks for is a page of a hundred issues, each body
 * at most 65,536 characters (about 20 MB in the worst UTF-8); the cap sits above it, so text people post can never
 * grow one run's memory without bound.
 */
export const CONNECTOR_RUN_MAX_BYTES = 32 * 1024 * 1024;

/** Takes one problem of a connector's config section: the key's path inside the section, and what is wrong with it. */
export type ConfigReport = (key: string, problem: string) => void;

/** What the loader hands a connector to build its ports from: nothing else of teamrig reaches it. */
export interface ConnectorDeps {
  /** Runs the connector's tool, each run held to CONNECTOR_RUN_TIMEOUT_MS and CONNECTOR_RUN_MAX_BYTES. */
  readonly run: ProgramRunner;
  /** The tool's API, for a connector whose tool has no command line to run: https only, no redirect followed. */
  readonly http: HttpClient;
  readonly credentials: CredentialStore;
  readonly env: Env;
  readonly scanner: SecretScanner;
  /** Whether text the connector posts ends with the made-with-teamrig footer. */
  readonly stamp: boolean;
  /**
   * The team the connector posts for, which the footer's hidden marker names (core/stamp.ts stampMarker, #3673), so a
   * reader of one account's posts tells its teams apart. Left out, the marker names no team.
   */
  readonly team?: string;
}

/** The ports a connector builds, one per kind it declares: a tool that is both kinds, as GitHub is, builds both. */
export interface ConnectorPorts {
  readonly tracker?: Tracker;
  readonly codeHost?: CodeHost;
  /** The chat app the user reads notices on (#2473): built only through defineChatConnector, with ChatDeps. */
  readonly chat?: ChatPort;
  /** The network the team's public posts go out on (#3933): built only through defineSocialConnector, with SocialDeps. */
  readonly social?: SocialPort;
  /**
   * The places the connector's config section names for its tracker, each written as the tracker's `repo` (Jira:
   * `<site>/<project key>` in lowercase), so an issue command reads them without knowing the connector's keys. Left
   * out by a connector whose places the team config names elsewhere (GitHub: `github.repos`).
   */
  readonly targets?: readonly string[];
  /**
   * How a task's ref names one of the tracker's issues, both ways. Left out by a connector whose refs core reads
   * itself (GitHub: issues/ref.ts).
   */
  readonly refs?: RefCodec;
}

/**
 * A connector's issue refs: its declaration's `refPrefix`, then an id only the connector reads (`jira:ENG-12`), so a
 * ref stays the same text whatever place the config names it by.
 */
export interface RefCodec {
  /** The ref of the tracker's issue `target`; undefined when the target is no place the connector's config names. */
  readonly refOf: (target: IssueTarget) => string | undefined;
  /** The issue `ref` names; undefined when it is another connector's ref, or names none of this one's places. */
  readonly parseRef: (ref: string) => IssueTarget | undefined;
  /**
   * The page of the tracker's issue `target`, built from the connector's config, never an address an answer sent: the
   * sync writes it as a closed issue's evidence. Undefined, as for refOf, when the target is no place the config names.
   */
  readonly pageOf: (target: IssueTarget) => string | undefined;
}

/** What the author of a connector writes: its declaration, how its config section is read, and how its ports are built. */
export interface ConnectorSpec<Ports extends ConnectorPorts, Config> {
  readonly declaration: ConnectorDeclaration;
  /**
   * Reads the connector's section of the team config, as the JSON holds it. Total: a wrong key is reported and reads
   * as its default, so a check of the config lists every problem at once and builds nothing.
   */
  readonly parseConfig: (section: JsonRecord, report: ConfigReport) => Config;
  readonly create: (deps: ConnectorDeps, config: Config) => Ports;
}

/**
 * The adapter of one outside tool, as the loader holds it: its declaration, and `configure`, which reads the tool's
 * config section and gives what builds its ports. The type its config reads as stays inside, so the loader holds
 * adapters of every config alike; a check of the config calls `configure` alone.
 */
export interface ConnectorAdapter<Ports extends ConnectorPorts = ConnectorPorts> {
  readonly declaration: ConnectorDeclaration;
  readonly configure: (section: JsonRecord, report: ConfigReport) => (deps: ConnectorDeps) => Ports;
}

/** What a section key the declaration does not list is reported as. */
function strayKeyProblem(declaration: ConnectorDeclaration): string {
  const known = Object.keys(declaration.configKeys);
  return `is no key of the ${declaration.name} connector; it takes ${known.length === 0 ? 'none' : known.join(', ')}`;
}

/** Reports each key of `section` the declaration does not list. */
function reportStrayKeys(declaration: ConnectorDeclaration, section: JsonRecord, report: ConfigReport): void {
  for (const key of Object.keys(section)) {
    if (!Object.hasOwn(declaration.configKeys, key)) {
      report(key, strayKeyProblem(declaration));
    }
  }
}

/** `section` with no `key`: what a connector sees of its section when core reads that key itself. */
function sectionWithout(section: JsonRecord, key: string): JsonRecord {
  return Object.fromEntries(Object.entries(section).filter(([each]) => each !== key));
}

/** What makes a connector of each outbound kind, as defineConnector's refusal names it. */
const OUTBOUND_MAKERS: Readonly<Record<OutboundKind, string>> = {
  chat: 'defineChatConnector, which hands it ChatDeps alone',
  social: 'defineSocialConnector, which hands it SocialDeps alone',
};

/** The default export of a connector's entry. A chat or social connector is made by a define function of its own. */
export function defineConnector<Ports extends ConnectorPorts, Config>(spec: ConnectorSpec<Ports, Config>): ConnectorAdapter<Ports> {
  const { declaration } = spec;
  const outbound = OUTBOUND_KINDS.find((kind) => declaration.kinds.includes(kind));
  if (outbound !== undefined) {
    throw new Error(`${declaration.id}: a ${outbound} connector is made by ${OUTBOUND_MAKERS[outbound]}`);
  }
  return {
    declaration,
    configure: (section, report) => {
      reportStrayKeys(declaration, section, report);
      const config = spec.parseConfig(section, report);
      return (deps) => spec.create(deps, config);
    },
  };
}

/** What the author of a chat connector writes: as ConnectorSpec, but its port is built from ChatDeps alone. */
export interface ChatConnectorSpec<Config> {
  readonly declaration: ConnectorDeclaration;
  readonly parseConfig: (section: JsonRecord, report: ConfigReport) => Config;
  readonly create: (deps: ChatDeps, config: Config) => ChatPort;
}

/**
 * The narrower deps a chat connector gets from the loader's (#2473 review C2): its https client held to its
 * declaration's `chatHosts`, a credential handle that reads only its own keys, the scanner and the environment. The
 * program runner and the full credential store never reach it.
 */
export function chatDepsOf(deps: ConnectorDeps, declaration: ConnectorDeclaration): ChatDeps {
  return {
    http: hostLimitedHttp(deps.http, declaration.chatHosts ?? []),
    credentials: ownKeyCredentials(deps.credentials, declaration.id),
    env: deps.env,
    scanner: deps.scanner,
  };
}

/**
 * The one key of a chat connector's section that is core's, not the connector's: who it takes word from (#2473). The
 * config load reads it (src/config/parse.ts) and the connector never sees it, so no connector decides who is the owner.
 */
export const CHAT_SENDERS_KEY = 'senders';

/** The default export of a chat connector's entry: its port is built from chatDepsOf, never the full deps. */
export function defineChatConnector<Config>(spec: ChatConnectorSpec<Config>): ConnectorAdapter<{ readonly chat: ChatPort }> {
  const { declaration } = spec;
  return {
    declaration,
    configure: (section, report) => {
      const own = sectionWithout(section, CHAT_SENDERS_KEY);
      reportStrayKeys(declaration, own, report);
      const config = spec.parseConfig(own, report);
      return (deps) => ({ chat: spec.create(chatDepsOf(deps, declaration), config) });
    },
  };
}

/** What the author of a social connector writes: as ConnectorSpec, but its port is built from SocialDeps alone. */
export interface SocialConnectorSpec<Config> {
  readonly declaration: ConnectorDeclaration;
  /** Reads the section with the host's key taken out: core reads that one, and hands the host over in SocialDeps. */
  readonly parseConfig: (section: JsonRecord, report: ConfigReport) => Config;
  readonly create: (deps: SocialDeps, config: Config) => SocialPort;
}

/**
 * The narrower deps a social connector gets from the loader's: its https client held to the hosts of `reach`, a handle
 * on the one key saved for them, the scanner and the environment. The program runner and the full credential store
 * never reach it.
 */
export function socialDepsOf(deps: ConnectorDeps, reach: SocialReach): SocialDeps {
  return {
    http: socialHttp(deps.http, reach.hosts),
    hosts: reach.hosts,
    key: oneKey(deps.credentials, reach.keyName),
    env: deps.env,
    scanner: deps.scanner,
  };
}

/**
 * The default export of a social connector's entry: its port is built from socialDepsOf, never the full deps. A host
 * the config names is read here, not by the connector, so the one host it reaches and the key it sends there are bound
 * together by core. A section that names no host is no config problem: the port built is core's own, which answers why
 * nothing can be posted, and the connector is never created.
 */
export function defineSocialConnector<Config>(spec: SocialConnectorSpec<Config>): ConnectorAdapter<{ readonly social: SocialPort }> {
  const { declaration } = spec;
  const hosts = declaration.socialHosts ?? [];
  return {
    declaration,
    configure: (section, report) => {
      reportStrayKeys(declaration, section, report);
      const config = spec.parseConfig('configKey' in hosts ? sectionWithout(section, hosts.configKey) : section, report);
      const read = socialReachOf(declaration.id, hosts, section);
      switch (read.kind) {
        case 'bound':
          return (deps) => ({ social: spec.create(socialDepsOf(deps, read.reach), config) });
        case 'unset':
          return () => ({ social: unboundSocialPort(`connectors.${declaration.id}.${read.key} is not set: it names the host to post to`) });
        case 'invalid':
          report(read.key, read.problem);
          return () => ({ social: unboundSocialPort(`connectors.${declaration.id}.${read.key} ${read.problem}`) });
      }
    },
  };
}

/** Whether `value` lists at least one public host, each in lower case. */
function isHostList(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every((host) => typeof host === 'string' && isHostName(host));
}

/** Whether `value` names one of `configKeys`, the one that holds the host, and nothing else. */
function isHostKey(value: unknown, configKeys: unknown): boolean {
  if (!isRecord(value) || !isRecord(configKeys)) {
    return false;
  }
  const key = stringField(value, 'configKey');
  return Object.keys(value).length === 1 && key !== undefined && Object.hasOwn(configKeys, key);
}

/** The declaration's field that holds an outbound kind's hosts, whether its value names them, and what it must do. */
interface OutboundHosts {
  readonly field: 'chatHosts' | 'socialHosts';
  readonly names: (hosts: unknown, configKeys: unknown) => boolean;
  readonly must: string;
}

const OUTBOUND_HOSTS: Readonly<Record<OutboundKind, OutboundHosts>> = {
  chat: { field: 'chatHosts', names: isHostList, must: 'name each host its app is reached at, in lower case' },
  social: {
    field: 'socialHosts',
    names: (hosts, configKeys) => isHostList(hosts) || isHostKey(hosts, configKeys),
    must: 'name each host its network is reached at, in lower case, or the one of its configKeys that holds the host',
  },
};

/** What is wrong with the fields of the outbound `kind` in `declaration`, whose kinds are `kinds`. */
function outboundProblems(kind: OutboundKind, kinds: readonly ConnectorKind[], declaration: JsonRecord): readonly string[] {
  const { field, names, must } = OUTBOUND_HOSTS[kind];
  const hosts = declaration[field];
  if (!kinds.includes(kind)) {
    return hosts === undefined ? [] : [`its ${field} are only for a ${kind} connector`];
  }
  return [
    ...(kinds.length === 1 ? [] : [`a ${kind} connector is of the ${kind} kind alone`]),
    ...(names(hosts, declaration['configKeys']) ? [] : [`its ${field} must ${must}`]),
  ];
}

const OFF_SWITCH = /^TEAMRIG_[A-Z0-9_]+$/;

/**
 * Whether `value`, a declaration's `olderOffSwitches`, is left out or lists teamrig variables of its own: none of
 * teamrig's other variables (`ENV`), none of the `TEAMRIG_CONNECTOR_<ID>` shape every connector has already.
 */
function isOlderOffSwitches(value: unknown): boolean {
  const reserved: readonly string[] = Object.values(ENV);
  return (
    value === undefined ||
    (Array.isArray(value) && value.every((name) => typeof name === 'string' && OFF_SWITCH.test(name) && !name.startsWith(CONNECTOR_OFF_PREFIX) && !reserved.includes(name)))
  );
}

const REF_PREFIX = /^[a-z][a-z0-9-]*:$/;
const CONFIG_KEY = /^[a-z][a-zA-Z0-9]*$/;

function isConfigKeys(value: unknown): boolean {
  return isRecord(value) && Object.entries(value).every(([key, holds]) => CONFIG_KEY.test(key) && typeof holds === 'string' && holds.trim() !== '' && !holds.includes('\n'));
}

function kindsOf(declaration: JsonRecord): readonly ConnectorKind[] | undefined {
  const kinds: unknown = declaration['kinds'];
  if (!Array.isArray(kinds) || kinds.length === 0 || new Set(kinds).size !== kinds.length) {
    return undefined;
  }
  return kinds.every(isConnectorKind) ? kinds : undefined;
}

/** The rows that claim a feature of a kind the connector does not declare. */
function strayKindProblems(kinds: readonly ConnectorKind[], manifest: unknown): readonly string[] {
  if (!isRecord(manifest)) {
    return [];
  }
  return featuresOf('connector').flatMap((row) => {
    const support = manifest[row.id];
    const stray = !kinds.some((kind) => kind === row.group) && isSupport(support) && support.kind !== 'unsupported';
    return stray ? [`${row.id} is not unsupported, but its kinds do not list ${row.group}`] : [];
  });
}

export function connectorDeclarationProblems(value: unknown): readonly string[] {
  const shared = declarationProblems('connector', value);
  if (!isRecord(value)) {
    return shared;
  }
  const kinds = kindsOf(value);
  const refPrefix = stringField(value, 'refPrefix');
  return [
    ...shared,
    ...(kinds === undefined ? ['its kinds must list tracker, codehost, chat or social, each once'] : [...strayKindProblems(kinds, value['manifest']), ...OUTBOUND_KINDS.flatMap((kind) => outboundProblems(kind, kinds, value))]),
    ...(refPrefix !== undefined && REF_PREFIX.test(refPrefix) ? [] : ['its refPrefix must be a lower-case word ending in a colon']),
    ...(isConfigKeys(value['configKeys']) ? [] : ['its configKeys must name each config key in camelCase beside one line on what it holds']),
    ...(value['levelNames'] === undefined || isLevelNames(value['levelNames'])
      ? []
      : [`its levelNames must name each of ${NAMED_LEVELS.join(', ')} with a singular and a plural, each one line of at most ${MAX_LEVEL_LABEL} characters`]),
    ...(isOlderOffSwitches(value['olderOffSwitches']) ? [] : [`its olderOffSwitches must each be a TEAMRIG_ variable in upper case, none of teamrig's own nor ${CONNECTOR_OFF_PREFIX}<ID>`]),
  ];
}

export function isConnectorDeclaration(value: unknown): value is ConnectorDeclaration {
  return connectorDeclarationProblems(value).length === 0;
}

/** What stops `value` from being a connector's entry; empty when it is one. */
export function connectorAdapterProblems(value: unknown): readonly string[] {
  const entry = adapterEntry(value, 'configure');
  return entry === undefined ? ['its entry is not made by defineConnector: it needs a declaration and a configure function'] : connectorDeclarationProblems(entry.declaration);
}

export function isConnectorAdapter(value: unknown): value is ConnectorAdapter {
  return connectorAdapterProblems(value).length === 0;
}

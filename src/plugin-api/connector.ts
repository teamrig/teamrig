import type { CredentialStore } from '../core/credentials.ts';
import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import { CONNECTOR_OFF_PREFIX, ENV, type Env } from '../core/home.ts';
import type { HttpClient } from '../core/http.ts';
import type { ProgramRunner } from '../core/program-runner.ts';
import type { SecretScanner } from '../core/secrets.ts';
import { featuresOf, isConnectorKind, type ConnectorKind } from '../features/registry.ts';
import type { CodeHost, IssueTarget, Tracker } from '../issues/host.ts';
import { MAX_LEVEL_LABEL, NAMED_LEVELS, isLevelNames, type LevelNames } from '../register/level-names.ts';
import { hostLimitedHttp, ownKeyCredentials, type ChatDeps, type ChatPort } from './chat.ts';
import { adapterEntry, declarationProblems, type AdapterDeclaration } from './declaration.ts';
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
   * The variables that turned the connector off on a machine before every connector had `TEAMRIG_CONNECTOR_<ID>`,
   * each `TEAMRIG_` and upper case: set to `off`, each still does, and a queued step takes it from the machine as it
   * takes that one (T7104). Left out, none.
   */
  readonly olderOffSwitches?: readonly string[];
  /**
   * The credentials the connector reads from the operating system's store, so teamrig can name what stays saved when
   * the connector is removed, and delete it for a person who asks. Left out, none; never on a chat connector, whose
   * keys are named by its id alone (chatCredentialPrefix).
   */
  readonly credentials?: readonly ConnectorCredential[];
}

/**
 * One credential a connector reads, saved as `teamrig-<connector id>-<prefix><value of configKey>`, the value trimmed
 * and in lower case. Data only: teamrig builds the name and checks it, so no connector points a delete at another's key.
 */
export interface ConnectorCredential {
  /** The key of the connector's section whose value ends the name, one of its `configKeys`. */
  readonly configKey: string;
  /** What stands before that value, lower-case words each ending in `-` (`oauth-`), where one value has two credentials. */
  readonly prefix?: string;
  /** What it is, in the words a person knows it by: one line that reads after "the". */
  readonly what: string;
  /** The https page a person ends it on, which deleting the saved copy does not do. */
  readonly revokeAt: string;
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

/** The default export of a connector's entry. A chat connector is made by defineChatConnector instead. */
export function defineConnector<Ports extends ConnectorPorts, Config>(spec: ConnectorSpec<Ports, Config>): ConnectorAdapter<Ports> {
  const { declaration } = spec;
  if (declaration.kinds.includes('chat')) {
    throw new Error(`${declaration.id}: a chat connector is made by defineChatConnector, which hands it ChatDeps alone`);
  }
  return {
    declaration,
    configure: (section, report) => {
      for (const key of Object.keys(section)) {
        if (!Object.hasOwn(declaration.configKeys, key)) {
          report(key, strayKeyProblem(declaration));
        }
      }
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
      const own = Object.fromEntries(Object.entries(section).filter(([key]) => key !== CHAT_SENDERS_KEY));
      for (const key of Object.keys(own)) {
        if (!Object.hasOwn(declaration.configKeys, key)) {
          report(key, strayKeyProblem(declaration));
        }
      }
      const config = spec.parseConfig(own, report);
      return (deps) => ({ chat: spec.create(chatDepsOf(deps, declaration), config) });
    },
  };
}

const CHAT_HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** What is wrong with the chat fields of a declaration whose kinds are `kinds`. */
function chatProblems(kinds: readonly ConnectorKind[], hosts: unknown): readonly string[] {
  const chat = kinds.includes('chat');
  if (!chat) {
    return hosts === undefined ? [] : ['its chatHosts are only for a chat connector'];
  }
  return [
    ...(kinds.length === 1 ? [] : ['a chat connector is of the chat kind alone']),
    ...(Array.isArray(hosts) && hosts.length > 0 && hosts.every((host) => typeof host === 'string' && CHAT_HOST.test(host))
      ? []
      : ['its chatHosts must name each host its app is reached at, in lower case']),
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

const CREDENTIAL_PREFIX = /^([a-z][a-z0-9]*-)+$/;

/** What is wrong with a declaration's `credentials`, given its kinds and config keys. */
function credentialProblems(declaration: JsonRecord): readonly string[] {
  const credentials = declaration['credentials'];
  if (credentials === undefined) {
    return [];
  }
  if (kindsOf(declaration)?.includes('chat') === true) {
    return ["its credentials are not for a chat connector, whose keys are named by its id"];
  }
  const keys = declaration['configKeys'];
  return Array.isArray(credentials) && credentials.every((credential) => isCredential(credential, isRecord(keys) ? keys : {}))
    ? []
    : ['its credentials must each name one of its configKeys, what the credential is in one line, the https page that revokes it, and any prefix as lower-case words each ending in -'];
}

function isCredential(value: unknown, configKeys: JsonRecord): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const configKey = stringField(value, 'configKey');
  const what = stringField(value, 'what');
  const revokeAt = stringField(value, 'revokeAt');
  const prefix = value['prefix'];
  return (
    configKey !== undefined &&
    Object.hasOwn(configKeys, configKey) &&
    what !== undefined &&
    what.trim() !== '' &&
    !what.includes('\n') &&
    revokeAt !== undefined &&
    URL.canParse(revokeAt) &&
    new URL(revokeAt).protocol === 'https:' &&
    (prefix === undefined || (typeof prefix === 'string' && CREDENTIAL_PREFIX.test(prefix)))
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
    ...(kinds === undefined ? ['its kinds must list tracker, codehost or chat, each once'] : [...strayKindProblems(kinds, value['manifest']), ...chatProblems(kinds, value['chatHosts'])]),
    ...(refPrefix !== undefined && REF_PREFIX.test(refPrefix) ? [] : ['its refPrefix must be a lower-case word ending in a colon']),
    ...(isConfigKeys(value['configKeys']) ? [] : ['its configKeys must name each config key in camelCase beside one line on what it holds']),
    ...(value['levelNames'] === undefined || isLevelNames(value['levelNames'])
      ? []
      : [`its levelNames must name each of ${NAMED_LEVELS.join(', ')} with a singular and a plural, each one line of at most ${MAX_LEVEL_LABEL} characters`]),
    ...(isOlderOffSwitches(value['olderOffSwitches']) ? [] : [`its olderOffSwitches must each be a TEAMRIG_ variable in upper case, none of teamrig's own nor ${CONNECTOR_OFF_PREFIX}<ID>`]),
    ...credentialProblems(value),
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

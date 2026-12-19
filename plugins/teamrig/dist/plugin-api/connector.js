import { isRecord, stringField } from "../core/guards.js";
import { CONNECTOR_OFF_PREFIX, ENV } from "../core/home.js";
import { featuresOf, isConnectorKind } from "../features/registry.js";
import { MAX_LEVEL_LABEL, NAMED_LEVELS, isLevelNames } from "../register/level-names.js";
import { hostLimitedHttp, ownKeyCredentials } from "./chat.js";
import { adapterEntry, declarationProblems } from "./declaration.js";
import { isSupport } from "./support.js";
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
/** What a section key the declaration does not list is reported as. */
function strayKeyProblem(declaration) {
    const known = Object.keys(declaration.configKeys);
    return `is no key of the ${declaration.name} connector; it takes ${known.length === 0 ? 'none' : known.join(', ')}`;
}
/** The default export of a connector's entry. A chat connector is made by defineChatConnector instead. */
export function defineConnector(spec) {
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
/**
 * The narrower deps a chat connector gets from the loader's (#2473 review C2): its https client held to its
 * declaration's `chatHosts`, a credential handle that reads only its own keys, the scanner and the environment. The
 * program runner and the full credential store never reach it.
 */
export function chatDepsOf(deps, declaration) {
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
export function defineChatConnector(spec) {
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
function chatProblems(kinds, hosts) {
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
function isOlderOffSwitches(value) {
    const reserved = Object.values(ENV);
    return (value === undefined ||
        (Array.isArray(value) && value.every((name) => typeof name === 'string' && OFF_SWITCH.test(name) && !name.startsWith(CONNECTOR_OFF_PREFIX) && !reserved.includes(name))));
}
const REF_PREFIX = /^[a-z][a-z0-9-]*:$/;
const CONFIG_KEY = /^[a-z][a-zA-Z0-9]*$/;
function isConfigKeys(value) {
    return isRecord(value) && Object.entries(value).every(([key, holds]) => CONFIG_KEY.test(key) && typeof holds === 'string' && holds.trim() !== '' && !holds.includes('\n'));
}
function kindsOf(declaration) {
    const kinds = declaration['kinds'];
    if (!Array.isArray(kinds) || kinds.length === 0 || new Set(kinds).size !== kinds.length) {
        return undefined;
    }
    return kinds.every(isConnectorKind) ? kinds : undefined;
}
/** The rows that claim a feature of a kind the connector does not declare. */
function strayKindProblems(kinds, manifest) {
    if (!isRecord(manifest)) {
        return [];
    }
    return featuresOf('connector').flatMap((row) => {
        const support = manifest[row.id];
        const stray = !kinds.some((kind) => kind === row.group) && isSupport(support) && support.kind !== 'unsupported';
        return stray ? [`${row.id} is not unsupported, but its kinds do not list ${row.group}`] : [];
    });
}
export function connectorDeclarationProblems(value) {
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
    ];
}
export function isConnectorDeclaration(value) {
    return connectorDeclarationProblems(value).length === 0;
}
/** What stops `value` from being a connector's entry; empty when it is one. */
export function connectorAdapterProblems(value) {
    const entry = adapterEntry(value, 'configure');
    return entry === undefined ? ['its entry is not made by defineConnector: it needs a declaration and a configure function'] : connectorDeclarationProblems(entry.declaration);
}
export function isConnectorAdapter(value) {
    return connectorAdapterProblems(value).length === 0;
}

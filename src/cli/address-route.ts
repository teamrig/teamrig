import { SHIPPED_CONNECTOR_DECLARATIONS } from '../composition/connector-switches.ts';
import { loadConnector } from '../composition/loader.ts';
import { listedPlaces, teamConnectors, type ConnectorsConfig } from '../composition/team-connectors.ts';
import type { SecretScanner } from '../core/secrets.ts';
import type { ConnectorDeclaration, ConnectorPorts } from '../plugin-api/index.ts';
import { HostAdapterError, connectorPortsOf, connectorTeamOf, type ConnectorLoader, type HostRuntime } from './issue-hosts.ts';
import { RefusedError } from './runtime.ts';

/** What an address names, as the ports take it: one item of a place, or the place itself. */
export type AddressTarget = { readonly kind: 'item'; readonly repo: string; readonly number: number } | { readonly kind: 'place'; readonly repo: string };

/**
 * Where a command's address leads: the connector that owns it, what it names, and the ports that connector built. A
 * connector may hold issues and no code, or the reverse, so a command asks the ports for the one it needs.
 */
export interface AddressRoute {
  readonly kind: 'routed';
  readonly id: string;
  readonly target: AddressTarget;
  readonly ports: ConnectorPorts;
}

/** A route, or why the address has none. A value, not a throw: a permission check falls back to its prompt on one. */
export type Routing = AddressRoute | { readonly kind: 'refused'; readonly reason: string };

/** What an address is routed over: the team's config, and what a connector is built from. */
export interface RouteWorld {
  /** The team's name, which a stamped post's hidden marker names. */
  readonly team: string;
  readonly config: ConnectorsConfig;
  readonly runtime: HostRuntime;
  readonly scanner: SecretScanner;
  readonly declarations?: readonly ConnectorDeclaration[];
  readonly load?: ConnectorLoader;
}

/** The word and colon an address starts with, in any case, so a mistyped prefix is named and never read as a bare address. */
const PREFIX = /^[a-z][a-z0-9-]*:/i;

/** One connector with its ports built, and the places the team config lists for it. */
interface Built {
  readonly declaration: ConnectorDeclaration;
  readonly ports: ConnectorPorts;
  readonly listed: readonly string[];
}

function refused(reason: string): Routing {
  return { kind: 'refused', reason };
}

/** Whether a connector holds items or places a command can be addressed to: a chat app holds neither. */
function isAddressed(declaration: ConnectorDeclaration): boolean {
  return declaration.kinds.includes('tracker') || declaration.kinds.includes('codehost');
}

async function built(declaration: ConnectorDeclaration, world: RouteWorld): Promise<Built> {
  const { team, config, runtime, scanner, load = loadConnector } = world;
  const ports = await connectorPortsOf(declaration.id, runtime, scanner, connectorTeamOf(team, config), load);
  return { declaration, ports, listed: listedPlaces(config, declaration.id, ports.targets) };
}

/** What `address`, its prefix on it, names for the connector; undefined when the connector reads neither an item nor a place in it. */
function targetOf({ ports }: Built, address: string): AddressTarget | undefined {
  const item = ports.refs?.parseRef(address);
  if (item !== undefined) {
    return { kind: 'item', repo: item.repo, number: item.number };
  }
  const repo = ports.places?.parseAddress(address);
  return repo === undefined ? undefined : { kind: 'place', repo };
}

/** The addresses of the places the team config lists for the connectors, as a refusal shows them. */
function listedText(connectors: readonly Built[]): string {
  const addresses = connectors.flatMap(({ ports, listed }) => listed.map((repo) => ports.places?.addressOf(repo) ?? repo));
  return addresses.length === 0 ? 'it lists none' : `it lists ${addresses.join(', ')}`;
}

/** Why no connector in use owns `prefix`, and which prefixes an address of this team may start with. */
function strayPrefixReason(address: string, prefix: string, all: readonly ConnectorDeclaration[], inUse: readonly ConnectorDeclaration[]): string {
  const unused = all.find(({ refPrefix }) => refPrefix === prefix);
  const usable = inUse.filter(isAddressed).map(({ refPrefix }) => refPrefix);
  const why = unused === undefined ? `no connector's addresses start with ${prefix}` : `the team config does not use ${unused.name}`;
  const instead = usable.length === 0 ? 'it names no connector an address can lead to' : `an address here starts with ${usable.join(' or ')}`;
  return `${address}: ${why}; ${instead}`;
}

/** Routes an address that starts with `declaration`'s prefix: no other connector is built, so another's config mistake cannot stop it. */
async function prefixedRoute(address: string, declaration: ConnectorDeclaration, world: RouteWorld): Promise<Routing> {
  if (!isAddressed(declaration)) {
    return refused(`${address}: ${declaration.name} is a chat app, and holds no item or place a command can be addressed to`);
  }
  let connector: Built;
  try {
    connector = await built(declaration, world);
  } catch (error) {
    if (error instanceof RefusedError) {
      return refused(error.message);
    }
    throw error;
  }
  const target = targetOf(connector, address);
  if (target === undefined) {
    return refused(`${address} names no item or place of ${declaration.name}`);
  }
  return connector.listed.includes(target.repo)
    ? { kind: 'routed', id: declaration.id, target, ports: connector.ports }
    : refused(`${address} is at no place the team config lists for ${declaration.name}: ${listedText([connector])}`);
}

/** One connector built for a bare address, or what is wrong with its section or its adapter: another connector may own the address. */
async function tried(declaration: ConnectorDeclaration, world: RouteWorld): Promise<Built | string> {
  try {
    return await built(declaration, world);
  } catch (error) {
    if (error instanceof RefusedError || error instanceof HostAdapterError) {
      return error.message;
    }
    throw error;
  }
}

/**
 * Routes an address with no prefix to the one connector that reads it as a place the team config lists. Two that do
 * refuse it, and so does one that could not be built, as it may be the second: neither is settled by order.
 */
async function bareRoute(address: string, inUse: readonly ConnectorDeclaration[], world: RouteWorld): Promise<Routing> {
  const results = await Promise.all(inUse.filter(isAddressed).map((declaration) => tried(declaration, world)));
  const connectors = results.flatMap((result) => (typeof result === 'string' ? [] : [result]));
  const problems = results.flatMap((result) => (typeof result === 'string' ? [result] : []));
  const owners = connectors.flatMap((connector) => {
    const full = `${connector.declaration.refPrefix}${address}`;
    const target = targetOf(connector, full);
    return target !== undefined && connector.listed.includes(target.repo) ? [{ connector, target, full }] : [];
  });
  const fullForms = owners.map(({ full }) => full).join(' or ');
  if (problems.length > 0) {
    return refused(`${problems.join('; ')}${owners.length === 0 ? '' : `; until that is fixed, write ${address} in full: ${fullForms}`}`);
  }
  const [owner, ...more] = owners;
  if (owner === undefined) {
    return refused(`${address} names no item or place the team config lists: ${listedText(connectors)}`);
  }
  return more.length === 0
    ? { kind: 'routed', id: owner.connector.declaration.id, target: owner.target, ports: owner.connector.ports }
    : refused(`${address} is an address of more than one connector: write ${fullForms}`);
}

/**
 * The one answer to where a command's address leads: an address that starts with a connector's prefix goes to that
 * connector, and the same text without a prefix to the only connector in use that lists its place. Every other address
 * is refused before anything of a host is read or written. A connector turned off on this machine is still routed to:
 * the command checks that, as it says what it left undone.
 */
export async function routeOf(address: string, world: RouteWorld): Promise<Routing> {
  const text = address.trim();
  const all = world.declarations ?? SHIPPED_CONNECTOR_DECLARATIONS;
  const used = teamConnectors(world.config);
  const inUse = all.filter(({ id }) => used.has(id));
  const prefix = PREFIX.exec(text)?.[0];
  if (prefix === undefined) {
    return bareRoute(text, inUse, world);
  }
  const owner = inUse.find(({ refPrefix }) => refPrefix === prefix);
  return owner === undefined ? refused(strayPrefixReason(text, prefix, all, inUse)) : prefixedRoute(text, owner, world);
}

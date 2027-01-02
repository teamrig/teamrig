import { isDeepStrictEqual } from 'node:util';
import { settingValueOf } from '../config/setting-edit.ts';
import { isOwnerSettable, type SettingRow } from '../config/settings.ts';
import type { ServiceRoleConfig } from '../config/types.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { OwnerActChange } from './claims.ts';

/**
 * The check of the team's config against the owner acts the owner's key signed (T7521): each owner-settable key and
 * each service role holder and command must be what the newest signed act left, so a hand edit of config.json, or a
 * value set before the key was enrolled, shows until the owner signs it. A connector section is found only once a
 * signed act removed it (T7386): no act signs a section in, so one no act removed is not told. Pure: the caller
 * verifies each act's proof first and passes only the acts that hold.
 */

/** One part of the config no signed act accounts for: the dotted target and what is wrong with it, in words. */
export interface GateFinding {
  readonly target: string;
  readonly text: string;
}

/** What the check reads: the verified acts, oldest first by when each was signed, the team's setting rows, its service roles and its connector sections. */
export interface GateCheckInput {
  readonly changes: readonly OwnerActChange[];
  /** The schema's rows read against the team's file; undefined when the schema could not be read, so no key is checked. */
  readonly rows: readonly SettingRow[] | undefined;
  readonly roles: Readonly<Record<string, ServiceRoleConfig>>;
  /** Each connector's section of the config under its id. */
  readonly connectors: Readonly<Record<string, JsonRecord>>;
}

interface SignedRole {
  readonly holders: Set<string>;
  readonly commands: Set<string>;
}

/** What the signed acts left, newest last: each key's text (undefined for unset), each role's holders and commands, and the connectors removed. */
interface Signed {
  readonly settings: Map<string, string | undefined>;
  readonly roles: Map<string, SignedRole>;
  readonly removedConnectors: Set<string>;
}

/** The holder word a grant to every session of the team signs, and that `serviceRoles` holds as its holders. */
const TEAM_HOLDER = 'team';

/**
 * The key enrolment itself writes, before any key is pinned that could sign it, so no act can account for it. Left to
 * the proof's own state: each act is verified against the pins, whatever adapter signed it. Once an act sets it, it is
 * compared as any other key.
 */
const ENROLMENT_KEY = 'owner.proof.adapter';

/** Folds the acts as granted() and revoked() change the roles, so the signed state is what the commands wrote. */
function signedOf(changes: readonly OwnerActChange[]): Signed {
  const settings = new Map<string, string | undefined>();
  const roles = new Map<string, SignedRole>();
  const removedConnectors = new Set<string>();
  for (const change of changes) {
    switch (change.kind) {
      case 'settings':
        for (const set of change.sets) settings.set(set.path, set.text);
        break;
      case 'grant': {
        const role = roles.get(change.role) ?? { holders: new Set<string>(), commands: new Set<string>() };
        if (change.holder === TEAM_HOLDER) role.holders.clear();
        role.holders.add(change.holder);
        for (const command of change.commands) role.commands.add(command);
        roles.set(change.role, role);
        break;
      }
      case 'revoke': {
        const role = roles.get(change.role);
        if (change.holder === undefined || role === undefined) {
          roles.delete(change.role);
          break;
        }
        role.holders.delete(change.holder);
        if (role.holders.size === 0) roles.delete(change.role);
        break;
      }
      case 'connector-remove':
        removedConnectors.add(change.id);
        break;
    }
  }
  return { settings, roles, removedConnectors };
}

function shown(value: unknown): string {
  return value === undefined ? 'unset' : JSON.stringify(value);
}

/** The value a signed text gives the row, or undefined when it no longer reads as one (the schema changed since). */
function expectedOf(row: SettingRow, text: string | undefined): { readonly value: unknown } | undefined {
  if (text === undefined) return { value: row.default };
  const typed = settingValueOf(row, text);
  return typed.ok ? { value: typed.value } : undefined;
}

function settingFindings(rows: readonly SettingRow[], settings: ReadonlyMap<string, string | undefined>): GateFinding[] {
  const findings: GateFinding[] = [];
  for (const row of rows) {
    if (!isOwnerSettable(row)) continue;
    const expected = settings.has(row.path) ? expectedOf(row, settings.get(row.path)) : undefined;
    if (expected !== undefined) {
      if (!isDeepStrictEqual(row.value, expected.value)) {
        findings.push({ target: row.path, text: `${row.path} is ${shown(row.value)}, but the owner's key last signed ${shown(expected.value)}` });
      }
      continue;
    }
    if (!row.isDefault && row.path !== ENROLMENT_KEY) {
      findings.push({ target: row.path, text: `${row.path} is ${shown(row.value)}, which no act the owner's key signed set` });
    }
  }
  return findings;
}

/** A holder or command the owner took away by hand is less permission, so only what the config holds beyond the signed is found. */
function roleFindings(roles: Readonly<Record<string, ServiceRoleConfig>>, signed: ReadonlyMap<string, SignedRole>): GateFinding[] {
  const findings: GateFinding[] = [];
  for (const [name, role] of Object.entries(roles)) {
    const granted = signed.get(name);
    const holders = role.holders === TEAM_HOLDER ? [TEAM_HOLDER] : role.holders;
    for (const holder of holders) {
      if (granted?.holders.has(holder) === true) continue;
      findings.push({ target: roleHolderTarget(name, holder), text: `${holder} holds the service role ${name}, which no act the owner's key signed granted` });
    }
    for (const command of role.commands) {
      if (granted?.commands.has(command) === true) continue;
      findings.push({ target: roleCommandTarget(name, command), text: `the service role ${name} runs ${command}, which no act the owner's key signed granted` });
    }
  }
  return findings;
}

/** A section put back by hand after the owner's key signed its removal. */
function connectorFindings(connectors: Readonly<Record<string, JsonRecord>>, removed: ReadonlySet<string>): GateFinding[] {
  return Object.keys(connectors)
    .filter((id) => removed.has(id))
    .map((id) => ({ target: connectorTarget(id), text: `${connectorTarget(id)} is in the config, but the owner's key last signed its removal` }));
}

/** The target for a connector's whole section. */
export function connectorTarget(id: string): string {
  return `connectors.${id}`;
}

/** The target for a whole service role, which a revoke changes and a signed act missing from the log may have changed. */
export function roleTarget(name: string): string {
  return `serviceRoles.${name}`;
}

/** The finding's target for a holder of a role: a session id, or `team` for every session. */
export function roleHolderTarget(name: string, holder: string): string {
  return `${roleTarget(name)}.holders.${holder}`;
}

/** The finding's target for a command a role runs. */
export function roleCommandTarget(name: string, command: string): string {
  return `${roleTarget(name)}.commands.${command}`;
}

/** A signed change and when the owner's key was asked for it: the challenge's own time, which the signature covers. */
export interface DatedChange {
  /** ISO 8601 UTC, as the challenge writes it, so text order is time order. */
  readonly issuedAt: string;
  readonly change: OwnerActChange;
}

/** The changes oldest first by when each was signed; acts signed at one instant keep the order given. */
export function bySignedTime(dated: readonly DatedChange[]): readonly OwnerActChange[] {
  return dated.toSorted((a, b) => (a.issuedAt === b.issuedAt ? 0 : a.issuedAt < b.issuedAt ? -1 : 1)).map((entry) => entry.change);
}

/** The parts of the config a change is about: each key it sets, its whole service role, or its connector's section. */
export function targetsOf(change: OwnerActChange): readonly string[] {
  switch (change.kind) {
    case 'settings':
      return change.sets.map((set) => set.path);
    case 'grant':
    case 'revoke':
      return [roleTarget(change.role)];
    case 'connector-remove':
      return [connectorTarget(change.id)];
  }
}

function sameSetting(path: string, a: Signed, b: Signed): boolean {
  return a.settings.has(path) === b.settings.has(path) && a.settings.get(path) === b.settings.get(path);
}

/**
 * The targets whose signed state differs once the acts the log no longer holds are put back in their place: what
 * those missing acts still decide. An act the owner has since signed past decides nothing, so it gives no target. The
 * missing acts are weighed together, as two that say the same would each hide the other's loss.
 */
export function rolledBackTargets(verified: readonly DatedChange[], missing: readonly DatedChange[]): ReadonlySet<string> {
  const held = signedOf(bySignedTime(verified));
  const whole = signedOf(bySignedTime([...verified, ...missing]));
  const targets = new Set<string>();
  for (const path of new Set([...held.settings.keys(), ...whole.settings.keys()])) {
    if (!sameSetting(path, held, whole)) targets.add(path);
  }
  for (const name of new Set([...held.roles.keys(), ...whole.roles.keys()])) {
    if (!isDeepStrictEqual(held.roles.get(name), whole.roles.get(name))) targets.add(roleTarget(name));
  }
  // More acts only add removals, so what `held` lacks is the whole difference.
  for (const id of whole.removedConnectors) {
    if (!held.removedConnectors.has(id)) targets.add(connectorTarget(id));
  }
  return targets;
}

/** Every owner-settable key, service role grant and connector section the signed acts do not account for: keys first, in schema order. */
export function ownerGateFindings(input: GateCheckInput): readonly GateFinding[] {
  const signed = signedOf(input.changes);
  return [
    ...(input.rows === undefined ? [] : settingFindings(input.rows, signed.settings)),
    ...roleFindings(input.roles, signed.roles),
    ...connectorFindings(input.connectors, signed.removedConnectors),
  ];
}

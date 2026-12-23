import { isDeepStrictEqual } from 'node:util';
import { settingValueOf } from '../config/setting-edit.ts';
import { isOwnerSettable, type SettingRow } from '../config/settings.ts';
import type { ServiceRoleConfig } from '../config/types.ts';
import type { OwnerActChange } from './claims.ts';

/**
 * The check of the team's config against the owner acts the owner's key signed (T7521): each owner-settable key and
 * each service role holder and command must be what the newest signed act left, so a hand edit of config.json, or a
 * value set before the key was enrolled, shows until the owner signs it. Pure: the caller verifies each act's proof
 * first and passes only the acts that hold.
 */

/** One part of the config no signed act accounts for: the dotted target and what is wrong with it, in words. */
export interface GateFinding {
  readonly target: string;
  readonly text: string;
}

/** What the check reads: the verified acts in log order, the team's setting rows, and its service roles. */
export interface GateCheckInput {
  readonly changes: readonly OwnerActChange[];
  /** The schema's rows read against the team's file; undefined when the schema could not be read, so no key is checked. */
  readonly rows: readonly SettingRow[] | undefined;
  readonly roles: Readonly<Record<string, ServiceRoleConfig>>;
}

interface SignedRole {
  readonly holders: Set<string>;
  readonly commands: Set<string>;
}

/** What the signed acts left, newest last: each key's text (undefined for unset) and each role's holders and commands. */
interface Signed {
  readonly settings: Map<string, string | undefined>;
  readonly roles: Map<string, SignedRole>;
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
    }
  }
  return { settings, roles };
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

/** The finding's target for a holder of a role: a session id, or `team` for every session. */
export function roleHolderTarget(name: string, holder: string): string {
  return `serviceRoles.${name}.holders.${holder}`;
}

/** The finding's target for a command a role runs. */
export function roleCommandTarget(name: string, command: string): string {
  return `serviceRoles.${name}.commands.${command}`;
}

/** Every owner-settable key and service role grant the signed acts do not account for, keys first, in schema order. */
export function ownerGateFindings(input: GateCheckInput): readonly GateFinding[] {
  const signed = signedOf(input.changes);
  return [...(input.rows === undefined ? [] : settingFindings(input.rows, signed.settings)), ...roleFindings(input.roles, signed.roles)];
}

import { credentialsOf } from '../../composition/connector-credentials.ts';
import { SHIPPED_CONNECTOR_DECLARATIONS } from '../../composition/connector-switches.ts';
import { CONNECTOR_LIMITS } from '../../config/limits.ts';
import { settingAt } from '../../config/setting-edit.ts';
import type { CredentialStore } from '../../core/credentials.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { printable } from '../../core/printable.ts';
import { onePositional, type ParsedArgs } from '../args.ts';
import { configFileJson, openTeamKit, requireConfig, rewritableConfig } from '../kit.ts';
import { writeAsOwner } from '../owner-config-write.ts';
import { teamUnsignedTargets } from '../owner-gate-check.ts';
import { teamProofState } from '../owner-proof-act.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';

export const CONNECTOR_REMOVE_BACKUP_NAME = 'connector.remove';

/**
 * `connector remove <id> [--yes]`: takes a connector's whole section out of the team config, what the team may reach
 * outside, so the owner's key signs it (T7386). Without --yes any run sees the change. An id the config does not hold
 * is refused with the ones it does, so a mistyped id never reads as removed; only a section whose signed removal the
 * log lost is signed again as it stands. Refused while `chat.notices` still sends to the connector. The connector's
 * saved credentials stay: once it is removed, each is named with where to revoke it.
 */
export async function remove(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const id = onePositional(args, 'id');
  // Held to the shape the config load takes, before it becomes part of a dotted path: `jira.site` would name one key.
  if (!CONNECTOR_LIMITS.idPattern.test(id)) {
    throw new RefusedError(`"${id}" is no connector id (lower-case words joined by -, such as jira); nothing removed`);
  }
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const { path } = rewritableConfig(kit);
  const key = `connectors.${id}`;
  const unsigned = async (): Promise<boolean> =>
    (await teamUnsignedTargets(runtime, { paths: kit.paths, config }, () => Promise.resolve(undefined))).has(key);
  const file = await configFileJson(runtime, path);
  if (settingAt(file, key) === undefined && !(await unsigned())) {
    throw new RefusedError(`the team config has no connector "${id}"; ${heldText(file)}`);
  }
  const section = settingAt(file, key);
  const yes = args.switches.has('yes');
  const code = await writeAsOwner(runtime, {
    kit,
    config,
    path,
    key,
    value: undefined,
    act: connectorRemoveAct(id),
    proof: await teamProofState(runtime, kit.paths, config),
    unsigned,
    blocked: (now) => noticesBlock(now, id),
    yes,
    backupName: CONNECTOR_REMOVE_BACKUP_NAME,
    words: { command: 'connector remove', verb: 'remove', line: `${KIT_NAME} connector remove ${id} --yes`, shown: shownSection },
  });
  if (yes && code === EXIT.ok && isRecord(section)) {
    for (const line of await savedCredentialLines(runtime.credentials, id, section)) {
      runtime.out.stdout(line);
    }
  }
  return code;
}

/**
 * What the removed `section` leaves behind: each credential its connector declares that the store still holds, or that
 * could not be read, and how to end it. Never removed here, as another team on this computer may use the same one, and
 * read only to know it is there, never printed.
 */
async function savedCredentialLines(store: CredentialStore, id: string, section: JsonRecord): Promise<readonly string[]> {
  const declaration = SHIPPED_CONNECTOR_DECLARATIONS.find((shipped) => shipped.id === id);
  if (declaration === undefined) {
    return [`${KIT_NAME} does not ship the connector "${id}", so it cannot name a credential saved for it: look for one in ${store.label}`];
  }
  if (declaration.credentials === undefined) {
    return [`${declaration.name} declares no credential of its own; a key saved with ${KIT_NAME} key add stays saved: ${KIT_NAME} key list names the team's`];
  }
  const lines: string[] = [];
  for (const { name, what, revokeAt } of credentialsOf(declaration, section)) {
    const read = await store.read(name);
    const here = `${KIT_NAME} key remove --credential ${name} deletes it here`;
    if (read.kind === 'found') {
      lines.push(`still saved in ${store.label}: ${name}, the ${what}; it works until you revoke it at ${revokeAt}; ${here}, for every team on this computer that uses it`);
    } else if (read.kind === 'failed') {
      lines.push(`${name}, the ${what}, may still be saved: ${store.label} could not be read (${read.reason}); if it is, revoke it at ${revokeAt}; ${here}`);
    }
  }
  return lines;
}

/** The words the owner's key signs to remove a connector, which the owner-gate check reads back. */
export function connectorRemoveAct(id: string): readonly string[] {
  return ['connector', 'remove', id];
}

function heldText(file: JsonRecord): string {
  const connectors = file['connectors'];
  const ids = isRecord(connectors) ? Object.keys(connectors) : [];
  return ids.length === 0 ? 'it has none' : `it has ${ids.join(', ')}`;
}

/** Why the connector cannot go yet: each kind of notice that still sends to it, which would then send nothing. */
function noticesBlock(file: JsonRecord, id: string): string | undefined {
  const notices = settingAt(file, 'chat.notices');
  if (!isRecord(notices)) {
    return undefined;
  }
  const kinds = Object.entries(notices).flatMap(([kind, ids]) => (Array.isArray(ids) && ids.includes(id) ? [`chat.notices.${kind}`] : []));
  return kinds.length === 0 ? undefined : `${kinds.join(', ')} still ${kinds.length === 1 ? 'names' : 'name'} ${id}; take it out there first`;
}

/**
 * The section as the owner reads it before the key's prompt. JSON leaves DEL, the C1 controls and the format characters
 * as they are, so each is escaped here: none can redraw the line. Escaped, never refused, so the section can still go.
 */
function shownSection(value: unknown): string {
  return value === undefined ? '(unset)' : printable(JSON.stringify(value));
}

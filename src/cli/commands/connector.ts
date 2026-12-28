import { CONNECTOR_LIMITS } from '../../config/limits.ts';
import { settingAt } from '../../config/setting-edit.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { onePositional, type ParsedArgs } from '../args.ts';
import { configFileJson, openTeamKit, requireConfig, rewritableConfig } from '../kit.ts';
import { writeAsOwner } from '../owner-config-write.ts';
import { teamUnsignedTargets } from '../owner-gate-check.ts';
import { teamProofState } from '../owner-proof-act.ts';
import { RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';

export const CONNECTOR_REMOVE_BACKUP_NAME = 'connector.remove';

/**
 * `connector remove <id> [--yes]`: takes a connector's whole section out of the team config, what the team may reach
 * outside, so the owner's key signs it (T7386). Without --yes any run sees the change. An id the config does not hold
 * is refused with the ones it does, so a mistyped id never reads as removed; only a section whose signed removal the
 * log lost is signed again as it stands. Refused while `chat.notices` still sends to the connector.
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
  return writeAsOwner(runtime, {
    kit,
    config,
    path,
    key,
    value: undefined,
    act: connectorRemoveAct(id),
    proof: await teamProofState(runtime, kit.paths, config),
    unsigned,
    blocked: (now) => noticesBlock(now, id),
    yes: args.switches.has('yes'),
    backupName: CONNECTOR_REMOVE_BACKUP_NAME,
    words: { command: 'connector remove', verb: 'remove', line: `${KIT_NAME} connector remove ${id} --yes`, shown: shownSection },
  });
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

function shownSection(value: unknown): string {
  return value === undefined ? '(unset)' : JSON.stringify(value);
}

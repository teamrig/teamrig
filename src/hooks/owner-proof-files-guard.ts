import type { TeamPaths } from '../core/home.ts';
import type { EditCall, FileRoutes, HookEvent, HookReply } from '../ports/host/index.ts';
import { nativePathOf, openedNameOf } from './path-spelling.ts';
import { refusal } from './permission.ts';
import { folderKeySource, keyOf, openedPathOf, pathsOf, realKeyOf, segmentPattern, unheldAliasOf, type PlaceKeyEnv } from './place-keys.ts';
import { readRouteOf } from './read-route.ts';
import { namesTeamFolder, type TeamFolder, type TeamFolderEnv } from './team-folder-line.ts';

/**
 * The owner proof guard (T7863): three files of a team's state folder say what the owner's key signed. `teamrig check`
 * compares the owner-act log with the nonce ledger, so a change to one is told but a change to both is not, and the
 * enrolment record's being there is what keeps the proof on once a config lost its pins. Only the teamrig commands that
 * take the owner's proof write them, so a session's file tool writing one, by any spelling that reaches it, and a shell
 * line naming one with a team's folder in reach are refused. The file tools are held by each team's real paths, so a
 * state folder its config moved is held too; a shell line by the files' names. Like its siblings it reads only the
 * call: a glob, a line that moves the whole state folder, or a script the session starts still reaches the files.
 */

/** The held files' places in one team. */
export type OwnerProofFiles = Pick<TeamPaths, 'ownerActs' | 'ownerProofNonces' | 'ownerProofEnrolment'>;

/** The held files' names, as `teamPaths` (src/core/home.ts) gives them. */
const NAMES = ['owner-acts.jsonl', 'owner-proof-nonces.json', 'owner-proof-enrolment.json'];

/** Any held file's name or 8.3 short name, as a pattern of one path segment. */
const NAME = `(?:${NAMES.map(segmentPattern).join('|')})`;

const WHOLE_NAME = new RegExp(`^${NAME}$`, 'i');

/** A held file in a team's usual state folder, on a path in its compare form. */
export const OWNER_PROOF_FILE = new RegExp(String.raw`(?:^|/)teams/+[^/]+/+state/+${NAME}$`, 'i');

/** The held files as a shell line names them, each a path segment of its own. */
const FILES_IN_LINE: TeamFolder = {
  path: OWNER_PROOF_FILE,
  word: new RegExp(String.raw`(?<![\w.-])${NAME}(?![\w-]|\.+[\w-])`, 'i'),
};

export interface OwnerProofFilesEnv extends PlaceKeyEnv {
  /** Each team's held files, absolute. */
  readonly teams: readonly OwnerProofFiles[];
  /** The host's file read and search tools, which a refusal names; undefined on a host that reads files through its shell. */
  readonly fileRoutes: FileRoutes | undefined;
}

/** True when a compare key is a held file of one of the teams, by the file's path as given or its real path. */
async function isHeldKey(key: string, env: OwnerProofFilesEnv): Promise<boolean> {
  for (const { ownerActs, ownerProofNonces, ownerProofEnrolment } of env.teams) {
    for (const file of [ownerActs, ownerProofNonces, ownerProofEnrolment]) {
      const real = await realKeyOf(file, env);
      const spellings = [keyOf(file, env), ...(real === undefined ? [] : [real])];
      if (spellings.some((spelling) => new RegExp(`^${folderKeySource(spelling)}$`, 'i').test(key))) {
        return true;
      }
    }
  }
  return false;
}

/** What a written path reaches, in the refusal's words; undefined when it is no held file. */
async function reachOf(path: string, cwd: string, env: OwnerProofFilesEnv): Promise<string | undefined> {
  const alias = unheldAliasOf(path, env.platform);
  if (alias !== undefined) {
    return WHOLE_NAME.test(openedNameOf(path)) ? `a file of the owner's proofs by its name, through ${alias}, a spelling the guard cannot hold to one file` : undefined;
  }
  const absolute = pathsOf(env.platform).resolve(cwd, nativePathOf(openedPathOf(path, env.platform), env.platform));
  const real = await realKeyOf(absolute, env);
  // A team's files are resolved only for a name that may be one, so any other edit costs one real path.
  const named = [keyOf(absolute, env), ...(real === undefined ? [] : [real])].filter((key) => WHOLE_NAME.test(key.slice(key.lastIndexOf('/') + 1)));
  for (const key of named) {
    if (await isHeldKey(key, env)) {
      return "a file of a team's owner proofs";
    }
  }
  return undefined;
}

/** The refusal of a call that writes a held file or may, `reach` saying how. */
export function ownerProofFilesRefusalOf(reach: string, routes: FileRoutes | undefined): string {
  return (
    `teamrig owner proof guard: ${reach}. The owner-act log, the nonce ledger and the enrolment record say what the ` +
    "owner's key signed, so only the teamrig commands that take the owner's proof write them. Read one with " +
    `${readRouteOf(routes)}, and do not retry this or route around it: a file that looks wrong goes to the lead.`
  );
}

async function editReply(call: EditCall, cwd: string, env: OwnerProofFilesEnv): Promise<HookReply | undefined> {
  for (const { path } of call.files) {
    const reach = path === undefined ? undefined : await reachOf(path, cwd, env);
    if (path !== undefined && reach !== undefined) {
      return refusal(ownerProofFilesRefusalOf(`this ${call.name} writes ${path}, ${reach}`, env.fileRoutes), [path]);
    }
  }
  return undefined;
}

/** The guard's reply to a file tool's call: a refusal when it writes a held file of one of the teams, else none. */
export async function ownerProofFilesGuardReply(event: HookEvent, env: OwnerProofFilesEnv): Promise<HookReply | undefined> {
  const { call } = event;
  return call?.kind === 'edit' ? editReply(call, event.cwd ?? env.cwd, env) : undefined;
}

/** True when a shell line names a held file with a team's folder in reach; `texts` are the line and its readings. */
export function namesOwnerProofFile(texts: readonly string[], cwd: string, env: TeamFolderEnv): boolean {
  return namesTeamFolder(FILES_IN_LINE, texts, cwd, env);
}

import { posix } from 'node:path';
import type { EditCall, FileRoutes, HookEvent, HookReply } from '../ports/host/index.ts';
import { nativePathOf } from './path-spelling.ts';
import { refusal } from './permission.ts';
import { openReadRouteOf } from './read-route.ts';
import { folderKeySource, folderKeysOf, keyOf, openedPathOf, pathsOf, realKeyOf, segmentPattern, suffixPattern, unheldAliasOf, type PlaceKeyEnv } from './place-keys.ts';

/**
 * The handover write guard (T6385, security verdict T6381 N2): a team's handover folder holds each session's
 * `<id>/<id>.md` (T6412), the next steps its fresh start acts on, and `<id>.owner.md`, what the owner typed in the
 * session a refresh replaced, which that start reads as the owner's words. A session that writes another's could speak
 * as it, and one that writes any `.owner.md` could speak as the owner, so the guard refuses a file tool's write in any
 * team's handover folder but the tab's own `<id>/<id>.md` in its own team's. Like the delivery guard it reads only the call: a
 * shell line or a script still reaches the files, as sessions and the owner share one account (stopgap T791).
 */

/** A team's handover folder. */
export interface HandoverFolder {
  /** The folder, absolute. */
  readonly folder: string;
  /** Whether it is the tab's own team's, the only one where the tab's own handover is. */
  readonly own: boolean;
}

export interface HandoverWriteGuardEnv extends PlaceKeyEnv {
  /** Every team's handover folder the guard keeps. */
  readonly folders: readonly HandoverFolder[];
  /**
   * The team session the tab is bound to, or undefined for an unbound tab, read only when a write lands in a handover
   * folder. An unbound tab (its team config or roster did not load, or no session is bound) is refused every handover
   * write, its own team's folder too: it cannot tell whose `<id>.md` it holds, so letting it write one would let it
   * overwrite a teammate's next steps (security T6677, T6680).
   */
  readonly session: () => Promise<string | undefined>;
  /** The host's file read and search tools, which a refusal names; undefined on a host that reads files through its shell. */
  readonly fileRoutes: FileRoutes | undefined;
}

/** The name ending of the file teamrig alone writes: what the owner typed, which a fresh start acts on. */
const OWNER_TURNS_SUFFIX = '.owner.md';

/** A written key's place in a handover folder: the folder and what follows it, '' for the folder itself. */
interface Landing {
  readonly folder: HandoverFolder;
  readonly rest: string;
}

/** Where each key lands in a handover folder, by any spelling of the folder (its short name, its real path). */
async function landingsOf(keys: readonly string[], env: HandoverWriteGuardEnv): Promise<readonly Landing[]> {
  const landings: Landing[] = [];
  for (const folder of env.folders) {
    for (const folderKey of await folderKeysOf(folder.folder, env)) {
      const pattern = new RegExp(`^${folderKeySource(folderKey)}(?:/+(.*))?$`, 'i');
      for (const key of keys) {
        const match = pattern.exec(key);
        if (match !== null) {
          landings.push({ folder, rest: match[1] ?? '' });
        }
      }
    }
  }
  return landings;
}

/** The reader of the tab's session, read at most once per call. */
function onceOf(read: () => Promise<string | undefined>): () => Promise<string | undefined> {
  let session: Promise<string | undefined> | undefined;
  return () => (session ??= read());
}

/**
 * Why a landing is refused, or undefined when it is the tab's own handover, `<own>/<own>.md` in its own team's folder;
 * an unbound tab owns none. The `<own>.md` a teamrig before T6412 wrote straight in the folder is refused too: a start
 * moves it into the session's folder only while that folder holds none, so one written there now would never be read.
 */
async function landingRefusal(landing: Landing, session: () => Promise<string | undefined>, env: HandoverWriteGuardEnv): Promise<string | undefined> {
  const segments = landing.rest.split('/').filter((segment) => segment !== '');
  const name = segments.at(-1);
  if (name === undefined) {
    return 'the handover folder itself';
  }
  if (segments.length > 2) {
    return "a path below a session's handover folder, which holds only its handover";
  }
  if (new RegExp(`^${suffixPattern(OWNER_TURNS_SUFFIX)}$`, 'i').test(name)) {
    return 'what the owner typed, which only teamrig writes';
  }
  const own = await session();
  if (own === undefined) {
    return 'from a tab bound to no team session (its team config or roster did not load, or no session is bound), which cannot tell whose handover this is';
  }
  const ownFolder = posix.basename(keyOf(own, env));
  if (segments.length === 1) {
    return landing.folder.own && name === posix.basename(keyOf(`${own}.md`, env))
      ? `the handover's place before each session had a folder of its own; write ${own}/${own}.md instead`
      : `not ${own}'s own handover`;
  }
  return landing.folder.own && segments[0] === ownFolder && name === posix.basename(keyOf(`${own}.md`, env)) ? undefined : `not ${own}'s own handover`;
}

/** True when a segment of the path is a handover folder's name, by name or short name. */
function namesHandoverFolder(path: string, env: HandoverWriteGuardEnv): boolean {
  const names = env.folders.map(({ folder }) => segmentPattern(pathsOf(env.platform).basename(folder)));
  const pattern = new RegExp(`^(?:${names.join('|')})$`, 'i');
  return names.length > 0 && path.split(/[\\/]+/).some((segment) => pattern.test(segment.split(':')[0] ?? ''));
}

function reasonOf(tool: string, path: string, what: string, routes: FileRoutes | undefined): string {
  return (
    `teamrig handover guard: this ${tool} writes ${path}, ${what}. A session writes only its own handover (<id>/<id>.md) in ` +
    "its team's handover folder; teamrig alone writes each <id>.owner.md, what the owner typed, which a fresh start " +
    `acts on as the owner's words. Read a handover with ${openReadRouteOf(routes)}; do not retry this or route around it: ` +
    'one that looks wrong goes to its session or the lead.'
  );
}

/** Why one written path is refused, or undefined when it may be written. */
async function pathRefusal(path: string, cwd: string, session: () => Promise<string | undefined>, env: HandoverWriteGuardEnv): Promise<string | undefined> {
  const alias = unheldAliasOf(path, env.platform);
  if (alias !== undefined) {
    return namesHandoverFolder(path, env) ? `through ${alias}, a spelling the guard cannot hold to one file` : undefined;
  }
  const absolute = pathsOf(env.platform).resolve(cwd, nativePathOf(openedPathOf(path, env.platform), env.platform));
  const real = await realKeyOf(absolute, env);
  for (const landing of await landingsOf([keyOf(absolute, env), ...(real === undefined ? [] : [real])], env)) {
    const refused = await landingRefusal(landing, session, env);
    if (refused !== undefined) {
      return refused;
    }
  }
  return undefined;
}

/** The refusal of a file tool's call when a file it writes is in a handover folder and not the tab's own, else none. */
async function editReply(call: EditCall, cwd: string, env: HandoverWriteGuardEnv): Promise<HookReply | undefined> {
  const session = onceOf(env.session);
  for (const { path } of call.files) {
    if (path === undefined) {
      continue;
    }
    const refused = await pathRefusal(path, cwd, session, env);
    if (refused !== undefined) {
      return refusal(reasonOf(call.name, path, refused, env.fileRoutes), [path]);
    }
  }
  return undefined;
}

/** The guard's reply to a call before it runs: a refusal when a file tool writes a handover not the tab's own, else none. */
export async function handoverWriteGuardReply(event: HookEvent, env: HandoverWriteGuardEnv): Promise<HookReply | undefined> {
  const { call } = event;
  return call?.kind === 'edit' ? editReply(call, event.cwd ?? env.cwd, env) : undefined;
}

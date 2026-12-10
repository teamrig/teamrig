import { join } from 'node:path';
import type { FolderEntry, HostSessionFiles, TranscriptFolders } from '../../../plugin-api/index.ts';

/**
 * A Claude Code session id, the UUID its transcript files are named by: the folder layout read here is Claude
 * Code's, so this is its own shape, not the shared stores' neutral check (src/core/host-session.ts).
 */
const CLAUDE_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Claude Code's folder name for a project: its path with every character but a letter or digit made `-`. */
export function claudeProjectSlug(project: string): string {
  return project.replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * The parts of a project folder's name where a worktree's path goes on from its repository's: Claude Code's own
 * `<repo>/.claude/worktrees/<name>` and the common `<repo>/.worktrees/<branch>`, each `.` and `/` made `-`.
 */
const WORKTREE_MARKS = ['--claude-worktrees-', '--worktrees-'] as const;

/**
 * A project folder's name as a local report prints it (#3070): a worktree's folder folded into its repository's, so
 * a team working in worktrees reads as one project, and the person's home folder as `~`, so the name holds no
 * account name. A name that only looks like a worktree's (`-srv-my-worktrees-app`, no dot) stays as it is. A
 * Windows home (`C:\...`) matches without case, as Windows paths do: one session's folder may be `c--people-u`.
 */
export function claudePlaceOf(folder: string, userHome: string | undefined): string {
  const cuts = WORKTREE_MARKS.map((mark) => folder.indexOf(mark)).filter((at) => at > 0);
  const repo = cuts.length === 0 ? folder : folder.slice(0, Math.min(...cuts));
  if (userHome === undefined) {
    return repo;
  }
  const anyCase = WINDOWS_DRIVE.test(userHome);
  const home = claudeProjectSlug(userHome);
  const seen = anyCase ? repo.toLowerCase() : repo;
  const want = anyCase ? home.toLowerCase() : home;
  return seen === want ? '~' : seen.startsWith(`${want}-`) ? `~${repo.slice(home.length)}` : repo;
}

/** A Windows path's drive, `C:\` or `C:/`. */
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;

/** Where Claude Code keeps a session's own transcript for a project folder: `<projects>/<project slug>/<session>.jsonl`. */
export function projectTranscriptPath(projectsDir: string, project: string, hostSession: string): string {
  return join(projectsDir, claudeProjectSlug(project), `${hostSession}${TRANSCRIPT}`);
}

/**
 * A Claude Code session's transcript in `project`'s folder, the only one `claude --resume` finds when run there;
 * undefined when it has none there.
 */
export async function projectTranscriptIn(folders: TranscriptFolders, projectsDir: string, project: string, hostSession: string): Promise<string | undefined> {
  const own = projectTranscriptPath(projectsDir, project, hostSession);
  return (await folders.changedAt(own)) === undefined ? undefined : own;
}

/**
 * A Claude Code session's own transcript: in its project's folder when it has one there, else the newest of that
 * session in any project folder (a session Claude Code filed under another folder); undefined when it has none, or
 * when `projectsDir` is undefined: a host whose transcripts folder teamrig does not know.
 */
export async function findTranscript(folders: TranscriptFolders, projectsDir: string | undefined, project: string | undefined, hostSession: string): Promise<string | undefined> {
  if (projectsDir === undefined) {
    return undefined;
  }
  if (project !== undefined) {
    const own = projectTranscriptPath(projectsDir, project, hostSession);
    if ((await folders.changedAt(own)) !== undefined) {
      return own;
    }
  }
  let newest: { readonly path: string; readonly changedAt: number } | undefined;
  for (const entry of await folders.entries(projectsDir)) {
    if (!entry.folder) {
      continue;
    }
    const path = join(projectsDir, entry.name, `${hostSession}${TRANSCRIPT}`);
    const changedAt = await folders.changedAt(path);
    if (changedAt !== undefined && (newest === undefined || changedAt > newest.changedAt)) {
      newest = { path, changedAt };
    }
  }
  return newest?.path;
}

/**
 * The newest session transcript in a project's folder, `<projects>/<project slug>/<session>.jsonl` (a subagent's
 * left out): the one a session running there now writes. Undefined when the project has none.
 */
export async function newestProjectTranscript(folders: TranscriptFolders, projectsDir: string, project: string): Promise<string | undefined> {
  const dir = join(projectsDir, claudeProjectSlug(project));
  let newest: FolderEntry | undefined;
  for (const entry of await folders.entries(dir)) {
    const own = !entry.folder && entry.name.endsWith(TRANSCRIPT) && CLAUDE_SESSION_ID.test(entry.name.slice(0, -TRANSCRIPT.length));
    if (own && (newest === undefined || entry.changedAt > newest.changedAt)) {
      newest = entry;
    }
  }
  return newest === undefined ? undefined : join(dir, newest.name);
}



interface FoundFiles {
  readonly main: string[];
  readonly subagents: string[];
  /** The project folders its own transcripts are in, and those only its helpers wrote in. */
  readonly own: Set<string>;
  readonly helpers: Set<string>;
}

/** A session's place: the first by name of the folders its own transcripts are in, else of its helpers'. */
function placeOfFound(files: FoundFiles, userHome: string | undefined): string | undefined {
  const folder = [...(files.own.size > 0 ? files.own : files.helpers)].sort()[0];
  return folder === undefined ? undefined : claudePlaceOf(folder, userHome);
}

const TRANSCRIPT = '.jsonl';
const SUBAGENTS = 'subagents';

function jsonlChangedSince(entry: FolderEntry, since: number): boolean {
  return !entry.folder && entry.name.endsWith(TRANSCRIPT) && entry.changedAt >= since;
}

/**
 * Every Claude Code session with a transcript written since `since`: `<projects>/<project>/<session>.jsonl`,
 * and its subagents' `<projects>/<project>/<session>/subagents/*.jsonl`, which count as the session's.
 * Sorted by session id, so a run reads them in the same order every time, each with its place (`claudePlaceOf`, the
 * home folder told by `userHome`). None when `projectsDir` is undefined: a host whose transcripts folder teamrig does
 * not know.
 */
export async function discoverTranscripts(folders: TranscriptFolders, projectsDir: string | undefined, since: number, userHome?: string): Promise<HostSessionFiles[]> {
  if (projectsDir === undefined) {
    return [];
  }
  const found = new Map<string, FoundFiles>();
  const sessionOf = (id: string): FoundFiles => {
    const existing = found.get(id);
    if (existing !== undefined) {
      return existing;
    }
    const created: FoundFiles = { main: [], subagents: [], own: new Set(), helpers: new Set() };
    found.set(id, created);
    return created;
  };
  for (const project of await folders.entries(projectsDir)) {
    if (!project.folder) {
      continue;
    }
    const projectDir = join(projectsDir, project.name);
    for (const entry of await folders.entries(projectDir)) {
      const id = entry.folder ? entry.name : entry.name.slice(0, -TRANSCRIPT.length);
      if (!CLAUDE_SESSION_ID.test(id)) {
        continue;
      }
      if (!entry.folder) {
        if (jsonlChangedSince(entry, since)) {
          const session = sessionOf(id);
          session.main.push(join(projectDir, entry.name));
          session.own.add(project.name);
        }
        continue;
      }
      const subagentDir = join(projectDir, entry.name, SUBAGENTS);
      const written = (await folders.entries(subagentDir)).filter((sub) => jsonlChangedSince(sub, since));
      if (written.length > 0) {
        const session = sessionOf(id);
        session.subagents.push(...written.map((sub) => join(subagentDir, sub.name)).sort());
        session.helpers.add(project.name);
      }
    }
  }
  return [...found.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([hostSession, files]): HostSessionFiles => {
      const place = placeOfFound(files, userHome);
      return { hostSession, main: files.main.sort(), subagents: files.subagents, ...(place === undefined ? {} : { place }) };
    });
}

/**
 * When any of these Claude Code sessions last wrote its own transcript, in any project folder (epoch
 * ms); undefined when none has one, or when `projectsDir` is undefined (a host whose transcripts folder teamrig does
 * not know). It checks one path per session and project folder and never lists every transcript, so a hook can
 * afford it.
 */
export async function lastWriteOf(folders: TranscriptFolders, projectsDir: string | undefined, hostSessions: readonly string[]): Promise<number | undefined> {
  if (projectsDir === undefined) {
    return undefined;
  }
  let last: number | undefined;
  for (const project of await folders.entries(projectsDir)) {
    if (!project.folder) {
      continue;
    }
    for (const id of hostSessions) {
      const changedAt = await folders.changedAt(join(projectsDir, project.name, `${id}${TRANSCRIPT}`));
      if (changedAt !== undefined && (last === undefined || changedAt > last)) {
        last = changedAt;
      }
    }
  }
  return last;
}

import { readLines } from '../budget/cursor.ts';
import type { TranscriptSource } from '../budget/discover.ts';
import { transcriptLineOf } from '../budget/line.ts';
import { stringField } from '../core/guards.ts';
import { parseObject } from '../core/jsonl.ts';
import { isAtOrBelow, pathKey } from '../core/paths.ts';
import type { HostPaths, SessionTranscripts, ToolCallShape, TranscriptReader } from '../ports/host/index.ts';
import { addHookRun, hookRunOf, mayRecordHookRun, type HookOutput, type HookOutputs } from './scan-hook-output.ts';

/**
 * Each name in use, with the folders the sessions that used it started in (empty when no transcript said), a Claude
 * Code worktree's folder read as the same place in its repo.
 */
export type UsedIn = ReadonlyMap<string, ReadonlySet<string>>;

/** The skills and agent types the transcripts show in use, where the sessions started, and how much was read. */
export interface TranscriptUse {
  /** Each skill a `Skill` call loaded or a `/<name>` command ran, by name as called (`plugin:name` for a plugin's). */
  readonly skills: UsedIn;
  /** Each agent type an `Agent` call ran. */
  readonly agents: UsedIn;
  /** Each folder a session read started in (a transcript's first `cwd`, a worktree's read as its repo's), and how many transcripts started there. */
  readonly folders: ReadonlyMap<string, number>;
  /** What each context hook (SessionStart, UserPromptSubmit) printed into the context, by its event and command. */
  readonly hooks: HookOutputs;
  readonly transcripts: number;
  readonly bytes: number;
  /** The older transcripts of the window left unread once the bound was reached. */
  readonly unread: number;
  /**
   * Where the read window starts (epoch ms): the asked `since`, or when transcripts were left unread, when the oldest
   * one read last changed; every transcript changed after it was read.
   */
  readonly since: number;
}

/** What the transcripts of one project's sessions show in use. */
export interface ProjectUse {
  /** The transcripts read that started in the project's folder or below it. */
  readonly transcripts: number;
  readonly skills: ReadonlySet<string>;
  readonly agents: ReadonlySet<string>;
}

/** Which transcripts to read: those changed since `since`, newest first, until `maxBytes` are read. */
export interface UsageWindow {
  readonly since: number;
  /** No transcript is started once this many bytes are read, so the last one read may pass it. */
  readonly maxBytes: number;
  readonly chunkBytes?: number;
}

/** The host's reading of a place in one of its own worktrees as the same place in the project the worktree copies. */
export type WorktreePaths = Pick<HostPaths, 'worktreeRepo'>;

/** What the read goes through: the transcripts' bytes, the host's reader of their lines, and its reading of a start folder in one of its worktrees. */
export interface TranscriptUseDeps {
  readonly source: TranscriptSource;
  readonly reader: TranscriptReader;
  /** How the host shapes a tool call, so a skill or helper call is known whatever the host names its tool. */
  readonly toolCall: ToolCallShape;
  readonly paths: WorktreePaths;
}

/** The bytes read at a time: a transcript runs to hundreds of MB, and is never held whole. */
export const USE_CHUNK_BYTES = 8 * 1024 * 1024;

interface DatedTranscript {
  readonly path: string;
  readonly changedAt: number;
}

/** What one transcript shows: its first `cwd`, the skills and agent types it used, and its context hooks' runs (added to every transcript's). */
interface OneTranscript {
  cwd: string | undefined;
  readonly skills: Set<string>;
  readonly agents: Set<string>;
  readonly hooks: Map<string, HookOutput>;
}

function addCwd(line: string, one: OneTranscript): void {
  if (one.cwd === undefined && line.includes('"cwd"')) {
    const entry = parseObject(line);
    one.cwd = entry === undefined ? undefined : stringField(entry, 'cwd');
  }
}

// Every line goes to the reader, which skips the kinds it does not count before parsing, as the meter's read does: a
// skill or helper call is known by its kind, which a host's own tool name in the raw text cannot tell.
function addUses(reader: TranscriptReader, toolCall: ToolCallShape, line: string, one: OneTranscript): void {
  const parsed = transcriptLineOf(reader, line, toolCall);
  if (parsed?.kind === 'call') {
    for (const tool of parsed.tools) {
      if (tool.skill !== undefined) {
        one.skills.add(tool.skill);
      }
      if (tool.agent !== undefined) {
        one.agents.add(tool.agent);
      }
    }
  } else if (parsed?.kind === 'prompt') {
    parsed.commands.forEach((command) => one.skills.add(command));
  }
}

async function readOne({ source, reader, toolCall }: TranscriptUseDeps, path: string, one: OneTranscript, chunkBytes: number): Promise<number> {
  const size = (await source.size(path)) ?? 0;
  for (let offset = 0; offset < size; ) {
    const batch = await readLines(source, path, offset, size, chunkBytes);
    for (const line of batch.lines) {
      addCwd(line, one);
      addUses(reader, toolCall, line, one);
      const run = mayRecordHookRun(line) ? hookRunOf(line) : undefined;
      if (run !== undefined) {
        addHookRun(one.hooks, run);
      }
    }
    if (batch.end === offset) {
      break;
    }
    offset = batch.end;
  }
  return size;
}

/**
 * Where a session started, as the scan judges it: a folder in a Claude Code worktree as the same place in its repo,
 * since the worktree is a temporary copy, so a skill used there belongs in the repo's `.claude/skills` (T1593).
 */
function startFolderOf(paths: WorktreePaths, cwd: string | undefined): string | undefined {
  return cwd === undefined ? undefined : (paths.worktreeRepo(cwd) ?? cwd);
}

function addUsedIn(usedIn: Map<string, Set<string>>, names: ReadonlySet<string>, cwd: string | undefined): void {
  for (const name of names) {
    const folders = usedIn.get(name) ?? new Set<string>();
    if (cwd !== undefined) {
      folders.add(cwd);
    }
    usedIn.set(name, folders);
  }
}

/** The transcripts (sessions' and their subagents') changed since `since`, newest first, ties by path. */
async function newestFirst(source: TranscriptSource, sessions: SessionTranscripts | undefined, since: number): Promise<DatedTranscript[]> {
  const paths = (sessions === undefined ? [] : await sessions.sessionsSince(since)).flatMap((session) => [...session.main, ...session.subagents]);
  const dated = await Promise.all(paths.map(async (path) => ({ path, changedAt: (await source.changedAt(path)) ?? since })));
  return dated.sort((a, b) => b.changedAt - a.changedAt || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * The skills and agent types used in the transcripts (sessions' and their subagents') written since `window.since` in
 * any project on this machine, read newest first until `window.maxBytes`: a month of a busy machine's transcripts runs
 * to gigabytes. It reads each transcript `chunkBytes` at a time and parses only the lines that can name a use, and
 * the first one carrying a `cwd`, the folder the session started in, and what each context hook's runs printed: the
 * folder name a host files a transcript under can be a lossy slug (`a/b-c` and `a-b/c` share one), so it cannot say
 * where. Nothing used when `sessions` is undefined: a host whose transcript files teamrig does not find.
 */
export async function readTranscriptUse(deps: TranscriptUseDeps, sessions: SessionTranscripts | undefined, window: UsageWindow): Promise<TranscriptUse> {
  const skills = new Map<string, Set<string>>();
  const agents = new Map<string, Set<string>>();
  const folders = new Map<string, number>();
  const hooks = new Map<string, HookOutput>();
  const dated = await newestFirst(deps.source, sessions, window.since);
  let transcripts = 0;
  let bytes = 0;
  for (const { path } of dated) {
    if (bytes >= window.maxBytes) {
      break;
    }
    const one: OneTranscript = { cwd: undefined, skills: new Set(), agents: new Set(), hooks };
    bytes += await readOne(deps, path, one, window.chunkBytes ?? USE_CHUNK_BYTES);
    transcripts += 1;
    const cwd = startFolderOf(deps.paths, one.cwd);
    addUsedIn(skills, one.skills, cwd);
    addUsedIn(agents, one.agents, cwd);
    if (cwd !== undefined) {
      folders.set(cwd, (folders.get(cwd) ?? 0) + 1);
    }
  }
  const unread = dated.length - transcripts;
  const oldestRead = dated[transcripts - 1];
  const since = unread === 0 || oldestRead === undefined ? window.since : oldestRead.changedAt;
  return { skills, agents, folders, hooks, transcripts, bytes, unread, since };
}

function usedBelow(usedIn: UsedIn, project: string, platform: NodeJS.Platform): Set<string> {
  const names = [...usedIn].filter(([, folders]) => [...folders].some((folder) => isAtOrBelow(folder, project, platform)));
  return new Set(names.map(([name]) => name));
}

/** The folders none of the others holds, one spelling of each (the last), sorted: where a name was used, without the subfolders. */
export function outermostFolders(folders: Iterable<string>, platform: NodeJS.Platform = process.platform): string[] {
  const unique = [...new Map([...folders].map((folder) => [pathKey(folder, platform), folder])).values()].sort();
  return unique.filter((folder) => !unique.some((other) => other !== folder && isAtOrBelow(folder, other, platform)));
}

/**
 * What the sessions started in `project` or a folder below it used, out of what the transcripts read show; a project
 * in a Claude Code worktree is judged as its repo, the way the transcripts' start folders are.
 */
export function projectUse(use: TranscriptUse, project: string, paths: WorktreePaths, platform: NodeJS.Platform = process.platform): ProjectUse {
  const folder = paths.worktreeRepo(project) ?? project;
  const transcripts = [...use.folders].reduce((sum, [started, count]) => sum + (isAtOrBelow(started, folder, platform) ? count : 0), 0);
  return { transcripts, skills: usedBelow(use.skills, folder, platform), agents: usedBelow(use.agents, folder, platform) };
}

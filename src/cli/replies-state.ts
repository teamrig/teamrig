import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import type { TeamPaths } from '../core/home.ts';
import type { TimeZone } from '../core/zone.ts';
import { readClocks, type Clock, type ClocksRead, type ReplyTargets } from '../sync/clock.ts';
import { owedLine, owedReplies } from '../sync/replies.ts';
import { githubState } from './github-state.ts';

/**
 * Where an older teamrig kept the response clocks before the team's tracker-neutral replies file (T5796), newest
 * first: GitHub's connector folder (T5114), then the team's state folder. Each is format 1, read as GitHub's.
 */
export function earlierReplies(paths: TeamPaths): readonly string[] {
  return [join(githubState(paths).dir, 'clocks.json'), join(paths.state, 'github-clocks.json')];
}

/**
 * The running clocks of the team's replies file, or, while no sync has written it yet, of the newest file an older
 * teamrig left, so an upgrade keeps every clock. The older file is left where it is: a tab still running the older
 * teamrig may write it until it restarts, and nothing newer reads it once the replies file exists.
 */
export async function readReplies(files: Pick<Files, 'read'>, paths: TeamPaths): Promise<Map<string, Clock>> {
  return (await readRepliesFile(files, paths))?.read.clocks ?? new Map();
}

/** The file {@link readReplies} read and what its read left out; undefined while no file is there. */
export interface RepliesFileRead {
  readonly path: string;
  readonly read: ClocksRead;
}

/** {@link readReplies} with the file it read and what was left out, for a reader that must say so. */
export async function readRepliesFile(files: Pick<Files, 'read'>, paths: TeamPaths): Promise<RepliesFileRead | undefined> {
  for (const path of repliesFilesOf(paths)) {
    const text = await files.read(path);
    if (text !== undefined) {
      return { path, read: readClocks(text) };
    }
  }
  return undefined;
}

/** Every file {@link readReplies} may read, in the order it tries them: a revision's stamps are taken of these. */
export function repliesFilesOf(paths: TeamPaths): readonly string[] {
  return [paths.replies, ...earlierReplies(paths)];
}

/**
 * The start's one `REPLIES OWED` line for session `id` (sync/replies.ts owedLine), undefined when it owes none or the
 * replies file cannot be read: a start, and the hook's start note above all, must still reach the session.
 */
export async function repliesOwedLineOf(files: Pick<Files, 'read'>, paths: TeamPaths, targets: ReplyTargets, id: string, now: number, zone: TimeZone): Promise<string | undefined> {
  try {
    return owedLine(owedReplies(await readReplies(files, paths), id, now, targets), zone);
  } catch {
    return undefined;
  }
}

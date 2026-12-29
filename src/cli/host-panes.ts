import { osErrorText } from '../core/guards.ts';
import type { TeamPaths } from '../core/home.ts';
import { ID_PATTERN } from '../core/ids.ts';
import type { LockTimings } from '../core/lock.ts';
import { plainLine } from '../core/printable.ts';
import { HostPanes, type HostPane, type HostPanesRead } from '../open/host-panes.ts';
import type { Launcher } from '../open/launcher-census.ts';
import { fileLockOf } from './file-locks.ts';
import { openKit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';
import { teamsFolderOf } from './tree.ts';

/**
 * The locks of a team's record of host panes and of the file of wake tokens. Only a read and a write of one small file
 * run under either, so its holder is done long before the time after which a waiter takes the lock over.
 */
export const HOST_RECORD_TIMINGS: LockTimings = { ttlMs: 60_000, pollMs: 50, waitMs: 10_000 };

/** The team's record of host panes, on the runtime's files and its cross-process lock. */
export function hostPanesOf(runtime: CliRuntime, paths: Pick<TeamPaths, 'hostPanes' | 'hostPanesLock'>): HostPanes {
  return new HostPanes(paths.hostPanes, runtime.files, fileLockOf(runtime, paths.hostPanesLock, HOST_RECORD_TIMINGS));
}

/**
 * What the records of host panes say of a launcher: the host its session has a pane in, or may have one by an open
 * whose end is not known; or `unknown`, a record that may name it could not be read.
 */
export type HostHold = { readonly kind: 'host'; readonly host: string } | { readonly kind: 'unknown'; readonly why: string };

interface TeamRecord {
  readonly team: string;
  readonly read: HostPanesRead;
}

/** A team's record, unreadable too when its config does not load: the config may move the folder the record is in. */
async function recordOf(runtime: CliRuntime, team: string): Promise<TeamRecord> {
  try {
    const kit = await openKit(runtime, team);
    if (kit.load.status !== 'loaded' && kit.load.status !== 'missing') {
      return { team, read: { kind: 'unreadable', why: `the config of team ${team} did not load, so where its record is kept is not known` } };
    }
    return { team, read: await hostPanesOf(runtime, kit.paths).read() };
  } catch (error) {
    return { team, read: { kind: 'unreadable', why: `the config of team ${team} could not be read: ${osErrorText(error)}` } };
  }
}

function holdBy(records: readonly TeamRecord[], session: string): HostHold | undefined {
  let unknown: HostHold | undefined;
  for (const { read } of records) {
    if (read.kind === 'unreadable') {
      unknown ??= { kind: 'unknown', why: plainLine(read.why) };
      continue;
    }
    const held = read.sessions.get(session);
    const host = held?.pane?.host ?? held?.attempt?.host;
    if (host !== undefined) {
      return { kind: 'host', host: plainLine(host) };
    }
  }
  return unknown;
}

/** The record of every team under the kit home, or why the teams could not be listed. */
async function teamRecordsOf(runtime: CliRuntime): Promise<{ readonly kind: 'read'; readonly records: readonly TeamRecord[] } | { readonly kind: 'unknown'; readonly why: string }> {
  const folder = teamsFolderOf(runtime);
  try {
    const teams = await runtime.files.list(folder);
    return { kind: 'read', records: await Promise.all(teams.filter((team) => ID_PATTERN.test(team)).map((team) => recordOf(runtime, team))) };
  } catch (error) {
    return { kind: 'unknown', why: plainLine(`${folder} could not be listed: ${osErrorText(error)}`) };
  }
}

/**
 * Reads the record of every team under the kit home and answers, for a launcher, what they say of it: its own team's
 * record, or any team's for a launcher that names none. Read them after the processes are listed: an open is noted
 * before its host is asked, so a launcher a host started is then in the listing only with its record there too.
 */
export async function hostHoldsOf(runtime: CliRuntime): Promise<(launcher: Pick<Launcher, 'session' | 'team'>) => HostHold | undefined> {
  const read = await teamRecordsOf(runtime);
  if (read.kind === 'unknown') {
    return () => read;
  }
  const { records } = read;
  return ({ session, team }) => holdBy(team === undefined ? records : records.filter((record) => record.team === team), session);
}

/** Every pane a team's record names, of any team, or why that is not known: one record that does not read may name any. */
export async function recordedPanesOf(runtime: CliRuntime): Promise<{ readonly kind: 'read'; readonly panes: readonly HostPane[] } | { readonly kind: 'unknown'; readonly why: string }> {
  const read = await teamRecordsOf(runtime);
  if (read.kind === 'unknown') {
    return read;
  }
  const panes: HostPane[] = [];
  for (const record of read.records) {
    if (record.read.kind === 'unreadable') {
      return { kind: 'unknown', why: plainLine(record.read.why) };
    }
    panes.push(...[...record.read.sessions.values()].flatMap(({ pane }) => (pane === undefined ? [] : [pane])));
  }
  return { kind: 'read', panes };
}

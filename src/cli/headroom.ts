import type { KitConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import { ADMIT_TTL_MS, AdmitFile, admitFileOf } from '../delivery/admit-file.ts';
import { ceilingFullText, LIGHT_START, type CpuCeiling } from '../delivery/cpu-ceiling.ts';
import { deliveryPlaces } from '../delivery/places.ts';
import { cpuShortText, headroomFor, noRoomText, tabFloorOf, type Headroom } from '../sessions/headroom.ts';
import { runningPlaces } from '../sessions/measure.ts';
import { TabHolds, tabHoldsDir, type TabHold } from '../sessions/tab-holds.ts';
import { cpuCeilingOf } from './delivery-ports.ts';
import type { CliRuntime } from './runtime.ts';
import { sessionPlacesOf } from './session-places.ts';

type RoomConfig = Pick<KitConfig, 'delivery' | 'open' | 'host'>;

/**
 * The host's room for one more session of a team whose sessions are `ids`: its free memory, its commit charge, what
 * each of them running holds and what every team's tabs still loading hold (kept beside the host lock, which every
 * team shares). One process listing and one commit read, about a second each on Windows.
 */
async function headroomOf(runtime: CliRuntime, paths: TeamPaths, config: RoomConfig, ids: readonly string[]): Promise<Headroom> {
  const [found, commit, loading] = await Promise.all([sessionPlacesOf(runtime, paths, ids), runtime.memory.commit(), tabHoldsOf(runtime, paths, config).live()]);
  const running = found === undefined ? [] : runningPlaces(found.places);
  const room = {
    freeMb: runtime.memory.freeMb(),
    commit,
    runningMb: running.map((place) => place.treeMb),
    runningCommittedMb: running.flatMap((place) => (place.committedMb === undefined ? [] : [place.committedMb])),
    loading,
    teamTabs: teamTabsOf(paths.team, running.map((place) => place.id), loading),
  };
  return headroomFor(room, tabFloorOf(config.open.headroom, config.delivery.queue, runtime.memory.totalMb()), config.open.headroom);
}

/**
 * Why the host has no room to `what` now, undefined when it has, for who opens no tab by the answer. The CPU comes
 * first: on a full one the host's processes are not listed, which would load it more for an answer that is already no.
 */
export async function noRoomNow(runtime: CliRuntime, paths: TeamPaths, config: RoomConfig, ids: readonly string[], what: string): Promise<string | undefined> {
  const ceiling = ceilingOf(runtime, paths, config);
  const cpu = await ceiling.look(await ceiling.measure(), LIGHT_START);
  if (cpu.kind === 'full') {
    return cpuShortText(what, ceilingFullText(cpu));
  }
  const headroom = await headroomOf(runtime, paths, config, ids);
  return headroom.short.length === 0 ? undefined : noRoomText(what, headroom);
}

/**
 * The team's tabs open: its sessions running, plus the sessions of its tabs still loading that are not yet seen
 * running (a tab's process is listed before its session records it), each session once.
 */
export function teamTabsOf(team: string, running: readonly string[], loading: readonly Pick<TabHold, 'team' | 'session'>[]): number {
  const open = new Set(running);
  for (const hold of loading) {
    if (hold.team === team) {
      open.add(hold.session);
    }
  }
  return open.size;
}

/** The team's tabs open now ({@link teamTabsOf}), its sessions `running` and the host's live tab holds read. */
export async function teamTabsNow(runtime: CliRuntime, paths: TeamPaths, config: RoomConfig, running: readonly string[]): Promise<number> {
  return teamTabsOf(paths.team, running, await tabHoldsOf(runtime, paths, config).live());
}

function hostLockOf(paths: TeamPaths, config: RoomConfig): string {
  return deliveryPlaces(config.delivery, paths).hostLock;
}

function tabHoldsOf(runtime: CliRuntime, paths: TeamPaths, config: RoomConfig): TabHolds {
  return new TabHolds(tabHoldsDir(hostLockOf(paths, config)), runtime);
}

function ceilingOf(runtime: CliRuntime, paths: TeamPaths, config: RoomConfig): CpuCeiling {
  return cpuCeilingOf(runtime, hostLockOf(paths, config), config);
}

function admitFileFor(runtime: CliRuntime, paths: TeamPaths, config: RoomConfig): AdmitFile {
  const { files, clock, pid, sessionProcesses } = runtime;
  return new AdmitFile(admitFileOf(hostLockOf(paths, config)), { files, clock, pid, alive: (other) => sessionProcesses.alive(other) });
}

/** How long a tab's admission waits between looks while another admission holds the host's admit file. */
const ADMIT_POLL_MS = 1_000;

/** How long a tab's admission waits for the admit file: a live claim runs out within `ADMIT_TTL_MS`. */
export const ADMIT_WAIT_MS = ADMIT_TTL_MS + ADMIT_POLL_MS;

/** One tab about to open: its session, and whether it opens whatever the room (the lead, which decides which others run). */
export interface TabToOpen {
  readonly session: string;
  readonly anyRoom: boolean;
  /** Whether a person opens it, whose own command a full CPU never holds; memory and the tab cap do. */
  readonly byPerson: boolean;
}

/**
 * A tab's admission: `admitted` with the hold written for it while it loads (`holdId`) and, when it opens on a full
 * CPU, what was measured (`full`); `full` when the CPU holds it back; `no-room` with the room it lacks, or `busy` when other admissions held the host's admit file for all of `ADMIT_WAIT_MS`.
 */
export type TabAdmission =
  | { readonly kind: 'admitted'; readonly holdId: string; readonly full?: string }
  | { readonly kind: 'full'; readonly full: string }
  | { readonly kind: 'no-room'; readonly headroom: Headroom }
  | { readonly kind: 'busy' };

/** Why `what` (`open web`) was not admitted. */
export function notAdmittedText(what: string, admission: Exclude<TabAdmission, { readonly kind: 'admitted' }>): string {
  switch (admission.kind) {
    case 'busy':
      return admitBusyText(what);
    case 'full':
      return cpuShortText(what, admission.full);
    case 'no-room':
      return noRoomText(what, admission.headroom);
  }
}

/**
 * Admits one tab: under the host's admit file, which queued steps take too, so no tab or step reads the room another
 * just took as free, it reads the host's room and, where the tab fits (or opens whatever the room), writes a hold of
 * what the tab was counted at for `open.headroom.loadMinutes`, so every team's next admission counts the tab before
 * free memory shows it, and lists its start for the CPU's ceiling. The CPU is measured before the file is taken, as a
 * first measure takes two seconds, and a tab a full one holds back is refused before the host's processes are listed. A tab that opens whatever the room still waits for the file, and opens without it once the
 * wait is over.
 */
export async function admitTab(runtime: CliRuntime, paths: TeamPaths, config: RoomConfig, ids: readonly string[], tab: TabToOpen): Promise<TabAdmission> {
  const { clock } = runtime;
  const ceiling = ceilingOf(runtime, paths, config);
  const reading = await ceiling.measure();
  const admit = admitFileFor(runtime, paths, config);
  const holdId = runtime.newId();
  const claim = await claimWithin(runtime, admit, holdId);
  if (claim === undefined && !tab.anyRoom) {
    return { kind: 'busy' };
  }
  try {
    const cpu = await ceiling.look(reading, LIGHT_START);
    const full = cpu.kind === 'full' ? ceilingFullText(cpu) : undefined;
    if (full !== undefined && !tab.anyRoom && !tab.byPerson) {
      return { kind: 'full', full };
    }
    const headroom = await headroomOf(runtime, paths, config, ids);
    if (headroom.short.length > 0 && !tab.anyRoom) {
      return { kind: 'no-room', headroom };
    }
    const openedAt = clock.now();
    await tabHoldsOf(runtime, paths, config).add({
      id: holdId,
      team: paths.team,
      session: tab.session,
      needMb: headroom.needMb,
      needCommittedMb: headroom.needCommittedMb,
      openedAt: new Date(openedAt).toISOString(),
      expiresAt: new Date(openedAt + config.open.headroom.loadMinutes * 60_000).toISOString(),
    });
    await ceiling.note(LIGHT_START);
    return { kind: 'admitted', holdId, ...(full === undefined ? {} : { full }) };
  } finally {
    if (claim !== undefined) {
      await admit.release(claim);
    }
  }
}

/**
 * Lets one start that is no new session tab through the CPU's ceiling (a restart's tab, the UI's window), listing it;
 * why it may not go now, undefined when it may.
 */
export async function cpuHoldOf(runtime: CliRuntime, paths: TeamPaths, config: RoomConfig): Promise<string | undefined> {
  const ceiling = ceilingOf(runtime, paths, config);
  if (ceiling.off) {
    return undefined;
  }
  const reading = await ceiling.measure();
  const admit = admitFileFor(runtime, paths, config);
  const claim = await claimWithin(runtime, admit, runtime.newId());
  if (claim === undefined) {
    return `other starts were being admitted for all of ${ADMIT_WAIT_MS / 1000} s`;
  }
  try {
    const answer = await ceiling.admit(reading, LIGHT_START);
    return answer.kind === 'full' ? ceilingFullText(answer) : undefined;
  } finally {
    await admit.release(claim);
  }
}

/** The admit file's claim for `id`, looked for once a second for `ADMIT_WAIT_MS`; undefined if it stayed held. */
async function claimWithin(runtime: CliRuntime, admit: AdmitFile, id: string): Promise<string | undefined> {
  const deadline = runtime.clock.now() + ADMIT_WAIT_MS;
  for (;;) {
    const claim = await admit.claim(id);
    if (claim !== undefined || runtime.clock.now() >= deadline) {
      return claim;
    }
    await runtime.sleep(ADMIT_POLL_MS);
  }
}

/** Removes the hold of a tab that did not open, so the room it was counted at is free again at once. */
export async function dropTabHold(runtime: CliRuntime, paths: TeamPaths, config: RoomConfig, holdId: string): Promise<void> {
  await tabHoldsOf(runtime, paths, config).remove(holdId);
}

/** Why `what` waits: other admissions held the host's admit file for all of the wait. */
function admitBusyText(what: string): string {
  return `the host's room could not be read to ${what}: other tabs and queued steps were being admitted for all of ${ADMIT_WAIT_MS / 1000} s; try again`;
}

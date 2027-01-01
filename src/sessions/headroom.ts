import type { HeadroomConfig, QueueConfig } from '../config/types.ts';
import { ceilingFullText, type CeilingAnswer } from '../delivery/cpu-ceiling.ts';
import { commitCeilingMb, type CommitCharge } from '../delivery/memory.ts';
import { hostFloorMb, tabsText, type LoadingTab } from '../delivery/memory-gate.ts';
import { KIT_NAME } from '../core/home.ts';
import { median } from '../core/quantile.ts';

export type { LoadingTab };

/** What the host holds as one more session is about to be added. */
export interface HostRoom {
  /** The host's free memory, in MB. */
  readonly freeMb: number;
  /** The host's commit charge; undefined where it gives none. */
  readonly commit: CommitCharge | undefined;
  /** The MB each running session's Claude Code process tree holds: none when none runs or the host cannot list them. */
  readonly runningMb: readonly number[];
  /** The MB each running session's tree has committed: none when none runs or the host does not say (a `ps` list). */
  readonly runningCommittedMb: readonly number[];
  /** Every team's tabs opened and still loading (src/sessions/tab-holds.ts): free memory and the commit charge lag them. */
  readonly loading: readonly LoadingTab[];
  /** The team's own tabs open: its sessions running and its tabs still loading whose session is not yet seen running. */
  readonly teamTabs: number;
  /** Whether the host's CPU has room for one more start (`host.cpuMaxPct`). */
  readonly cpu: CeilingAnswer;
}

/**
 * One more session's fit: the MB it is counted to take from free memory (`needMb`) and to add to the commit charge
 * (`needCommittedMb`), and each reason the host has no room for it (none: it fits).
 */
export interface Headroom {
  readonly needMb: number;
  readonly needCommittedMb: number;
  readonly short: readonly string[];
  /** Only the CPU is short, which passes by itself: closing a session is not what makes the room. */
  readonly cpuOnly: boolean;
}

/** The MB free memory keeps with a new tab, and the config key it comes from, as a refusal names it. */
export interface TabFloor {
  readonly mb: number;
  readonly key: string;
}

/**
 * The floor a new tab leaves free on a host of `hostMb` RAM: `open.headroom.floorMb` when set, else what queued steps
 * keep free plus one heavy step's reserve, each at most an eighth of the host's RAM (as the memory gate scales its own
 * floor), so a tab opened at the floor still leaves a heavy step room. Fixed, the 6144 MB a 32 GB host keeps left a
 * 16 GB host running Windows and a browser no room for a second session (T7632); from 32 GB up nothing changes.
 */
export function tabFloorOf(headroom: Pick<HeadroomConfig, 'floorMb'>, queue: Pick<QueueConfig, 'memoryFloorMb' | 'heavyReserveMb'>, hostMb: number): TabFloor {
  if (headroom.floorMb !== undefined) {
    return { mb: headroom.floorMb, key: 'open.headroom.floorMb' };
  }
  const mb = hostFloorMb(queue.memoryFloorMb, hostMb) + hostFloorMb(queue.heavyReserveMb, hostMb);
  const scaled = mb < queue.memoryFloorMb + queue.heavyReserveMb ? `, each at most an eighth of the host's ${hostMb} MB` : '';
  return { mb, key: `delivery.queue.memoryFloorMb + heavyReserveMb${scaled}, while open.headroom.floorMb is unset` };
}

/** How a person keeps less free for a new tab: only the owner changes an `open.headroom` key (a resource change). */
export const LOWER_FLOOR_TEXT = `the owner may keep less free, in their own terminal: ${KIT_NAME} config set open.headroom.floorMb <MB> --yes`;

/** The median size in whole MB, or undefined for none. */
function medianOf(values: readonly number[]): number | undefined {
  const middle = median(values);
  return middle === null ? undefined : Math.round(middle);
}

function sumOf(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

/**
 * Whether the host has room for one more session. It is counted at the median running session's tree (what a
 * session holds on this host), else at `sessionMb`: its resident MB against free memory, and its committed MB
 * against the commit charge (a session commits about twice what it holds resident). The tabs still loading hold
 * their MB of both, since the host shows neither yet. Free memory less those holds must stay over `floor` with it,
 * and the commit charge with the holds at most `commitMaxPct` of the limit; a host that gives no commit charge is
 * checked on free memory only. A host whose CPU is full has no room either. A team at `maxTabs` open tabs has no room for one more, whatever the host holds.
 */
export function headroomFor(room: HostRoom, floor: TabFloor, config: HeadroomConfig): Headroom {
  const needMb = medianOf(room.runningMb) ?? config.sessionMb;
  const needCommittedMb = medianOf(room.runningCommittedMb) ?? config.sessionMb;
  const heldMb = sumOf(room.loading.map((tab) => tab.needMb));
  const heldCommittedMb = sumOf(room.loading.map((tab) => tab.needCommittedMb));
  const loading = tabsText(room.loading.length);
  const short: string[] = [];
  if (room.freeMb - heldMb < floor.mb + needMb) {
    const held = room.loading.length === 0 ? '' : `, ${heldMb} MB of it held for ${loading} still loading`;
    short.push(`${room.freeMb} MB free${held}, under the ${floor.mb} MB a new tab keeps free (${floor.key}) plus ${needMb} MB for it (${LOWER_FLOOR_TEXT})`);
  }
  const { commit } = room;
  const committed = commit === undefined ? 0 : commit.usedMb + heldCommittedMb + needCommittedMb;
  if (commit !== undefined && committed * 100 > config.commitMaxPct * commitCeilingMb(commit)) {
    const held = room.loading.length === 0 ? '' : ` and the ${loading} still loading`;
    short.push(`with it${held} the commit charge would be ${committed} MB, over ${config.commitMaxPct}% of ${ceilingText(commit)} (open.headroom.commitMaxPct)`);
  }
  const cap = tabCapShort(room.teamTabs, config.maxTabs);
  if (cap !== undefined) {
    short.push(cap);
  }
  const { cpu } = room;
  const cpuOnly = cpu.kind === 'full' && short.length === 0;
  if (cpu.kind === 'full') {
    short.push(ceilingFullText(cpu));
  }
  return { needMb, needCommittedMb, short, cpuOnly };
}

/** The limit a refusal judges against: `its 100000 MB limit`, or `the 130000 MB its 114000 MB limit can grow to with the page files`. */
function ceilingText(commit: CommitCharge): string {
  return commit.reachMb === undefined ? `its ${commit.limitMb} MB limit` : `the ${commit.reachMb} MB its ${commit.limitMb} MB limit can grow to with the page files`;
}

/** Why a team with `open` tabs has no room for one more under `maxTabs`; undefined under the cap or with none set. */
export function tabCapShort(open: number, maxTabs: number | undefined): string | undefined {
  if (maxTabs === undefined || open < maxTabs) {
    return undefined;
  }
  return `the team has ${tabsText(open)} open, at its cap of ${maxTabs} (open.headroom.maxTabs)`;
}

/** What `what` waits for while only the CPU is short. */
export function cpuShortText(what: string, full: string): string {
  return `no room on the host to ${what}: ${full}. Try again once it has room: ${KIT_NAME} pipeline shows what runs`;
}

/** Why `what` (`open web`, `hire web`) is refused: the host's room and how to make some. */
export function noRoomText(what: string, headroom: Headroom): string {
  if (headroom.cpuOnly) {
    return cpuShortText(what, headroom.short.join('; '));
  }
  const counted = `counted at ${headroom.needMb} MB resident and ${headroom.needCommittedMb} MB committed`;
  return `no room on the host to ${what}, ${counted}: ${headroom.short.join('; ')}. Close a session first: ${KIT_NAME} sessions lists what each one holds`;
}

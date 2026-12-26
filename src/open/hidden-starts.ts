/**
 * Every program teamrig starts hidden, to run on after the command that started it (`Processes.startHidden`), and the
 * rule each one keeps (T8046). Nobody sees such a program, so one that starts twice, stays after a newer teamrig took
 * over or never ends costs a machine unnoticed: three queue dispatchers of three releases once ran side by side, each
 * at a quarter of a core. `startHidden` takes a name of this list, so a start missing here does not compile.
 */

/** What one long-lived program serves: at most one of its kind runs for each. */
export type HiddenScope = 'team' | 'session' | 'detached folder' | 'host';

/** A program that does one act and ends with it. */
export interface OneActStart {
  readonly life: 'act';
  /** What keeps a second one from doing the same act, or why none has to. */
  readonly once: string;
}

/** A program that waits or watches, for minutes to hours: each rule names what keeps it. */
export interface LongLivedStart {
  readonly life: 'long';
  readonly scope: HiddenScope;
  /** What a second one of the same scope finds, and then ends. */
  readonly claim: string;
  /** How one of another teamrig release, or a newer request, takes over. */
  readonly handOver: string;
  /** When it ends with nothing left to do. */
  readonly idleEnd: string;
}

export const HIDDEN_STARTS = {
  'issue-watch': {
    life: 'long',
    scope: 'team',
    claim: "the team's watch lease, claimed under its lock",
    handOver: 'the lease of an older release counts as free, and the older watch ends at its next beat',
    idleEnd: 'after IDLE_STOP_MS with no session running, and after LIFETIME_MS at the latest',
  },
  'queue-dispatcher': {
    life: 'long',
    scope: 'detached folder',
    claim: "the folder's dispatcher record",
    handOver: 'an older one takes no more steps, gives the folder up and ends once its running steps end',
    idleEnd: 'at once when no step is parked, running or held',
  },
  'session-restart': {
    life: 'long',
    scope: 'session',
    claim: "the session's pending restart request, which names the one runner that may act on it",
    handOver: 'a newer request replaces the pending one, and the older runner ends as replaced',
    idleEnd: 'when the request is cancelled or done, and after GIVE_UP_MS when the session stays busy',
  },
  'meeting-spotlight': {
    life: 'long',
    scope: 'host',
    claim: "the host's spotlight holder file, which names the newest one",
    handOver: 'a newer spotlight names itself there, and the older one ends at its next look',
    idleEnd: 'when its meeting is no longer open, and at the time it was started until at the latest',
  },
  'closed-session-reopen': { life: 'act', once: "the session's pending mark, written under the idle pass's lock and held for IDLE_ACT_HOLD_MS" },
  'idle-act': { life: 'act', once: "the session's pending mark of the idle pass, held for IDLE_ACT_HOLD_MS" },
  'kit-auto-install': { life: 'act', once: 'a claim in the kit home, one check in KIT_AUTO_INSTALL_EVERY_MS' },
  'kit-self-install': { life: 'act', once: "the kit home's install lock, never waited on" },
  'kit-sweep': { life: 'act', once: 'a claim in the kit home, one sweep in OLD_KIT_SWEEP_EVERY_MS unless a release was just installed' },
  'usage-rollup': { life: 'act', once: 'a marker file for each day' },
  'week-trim': { life: 'act', once: 'a marker file for each day and stage' },
  'os-notice': { life: 'act', once: 'nothing: each notification is its own' },
} as const satisfies Readonly<Record<string, OneActStart | LongLivedStart>>;

/** The name of a hidden start, as `startHidden` takes it. */
export type HiddenStart = keyof typeof HIDDEN_STARTS;

import type { DayPlan } from '../budget/pause.ts';
import type { KitConfig } from '../config/types.ts';
import type { TimeZone } from '../core/zone.ts';
import type { TabNeed } from '../tabs/need.ts';
import type { Task } from './fold.ts';

/**
 * What a probe reads. Most settings do not come down from the team above, so a feature the team has off may be on in
 * another team of its tree: a probe of a feature only one team should turn on asks `otherTeams` first.
 */
export interface HintContext {
  /** The id of the team the check runs for, which its config does not hold. */
  readonly team: string;
  readonly config: KitConfig;
  readonly tasks: readonly Task[];
  /** The configs of the other teams of its tree; empty for a team on its own. */
  readonly otherTeams: readonly KitConfig[];
  /** When the check runs, in ms. */
  readonly now: number;
  /** The share of the weekly limit used, in percent; undefined while no usage reading tells it. */
  readonly usedPct: number | undefined;
  /**
   * The team's tabs whose AI CLI still runs, with what each asks the user; undefined when they could not be read, which
   * is not the same as none open: a probe that took it for none would call an open session closed.
   */
  readonly openTabs: readonly TabNeed[] | undefined;
  /** The account's day; undefined while it is unknown, or the budget's settings leave no hint to read it. */
  readonly day: DayPlan | undefined;
  /** How many teams this machine holds, of any tree, this one included. */
  readonly machineTeams: number;
  /** Whether the terminal the team's tabs open in can open one in a window of a given name. */
  readonly namesWindows: boolean;
  /** The team's zone, in which a task's due day is read. */
  readonly zone: TimeZone;
  /** When teamrig closed each session that is still closed, in ms by session id; empty where no hint reads it. */
  readonly closedSince: ReadonlyMap<string, number>;
}

/** One feature that is off by default, and when it would help. */
export interface FeatureHint {
  /** Its config key, as `teamrig config set` takes it. */
  readonly key: string;
  readonly isOff: (config: KitConfig) => boolean;
  /** Why it would help the team now, or undefined while it would not. */
  readonly wouldHelp: (context: HintContext) => string | undefined;
  /** The command that turns it on. */
  readonly turnOn: (context: HintContext) => string;
}

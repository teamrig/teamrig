import type { KitConfig } from '../config/types.ts';
import type { Task } from './fold.ts';

/** What a probe reads: the team's resolved config, so an inherited "on" prints nothing, and its tasks. */
export interface HintContext {
  readonly config: KitConfig;
  readonly tasks: readonly Task[];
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

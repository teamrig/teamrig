import type { KitConfig } from '../config/types.ts';
import { GITHUB_ACTOR } from '../register/policy.ts';
import type { ImportSource } from '../register/model.ts';

/** What the watch's private security reports read goes over, and how often. */
export interface SecurityReadPlan {
  /** The connector read: its id names the state folder and signs the lines posted. */
  readonly connector: ImportSource;
  readonly repos: readonly string[];
  /** Minutes between reads; 0 reads none. */
  readonly everyMinutes: number;
}

/** The read's plan (T7083): only GitHub keeps private reports today, so it is picked here and the command names none. */
export function securityReadPlanOf(config: Pick<KitConfig, 'github'>): SecurityReadPlan {
  return { connector: GITHUB_ACTOR, repos: config.github.repos, everyMinutes: config.github.securityReadMinutes };
}

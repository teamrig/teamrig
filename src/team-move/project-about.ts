import type { JsonRecord } from '../core/guards.ts';
import type { ImportPlan } from './import-plan.ts';
import { isReparented } from './parent-supply.ts';

const ABOUT = 'about';

/** The project's `about` block of a root team that an import hangs under a parent, so the team stops being a project. */
export interface LeftAbout {
  readonly team: string;
  readonly parent: string;
  /** The block as its config holds it, for the dry run to show what is lost. */
  readonly about: unknown;
}

/** `record` without its `about` block: only a root team keeps one, and a team under a parent is refused with it. */
export function withoutAbout(record: JsonRecord): JsonRecord {
  return Object.hasOwn(record, ABOUT) ? Object.fromEntries(Object.entries(record).filter(([key]) => key !== ABOUT)) : record;
}

/** The `about` block of each team the import hangs under a new parent, which its config here is written without. */
export function leftAbouts(plan: ImportPlan, records: ReadonlyMap<string, JsonRecord>): LeftAbout[] {
  return plan.teams.filter(isReparented).flatMap(({ name, parent }): LeftAbout[] => {
    const about = records.get(name)?.[ABOUT];
    return about === undefined ? [] : [{ team: name, parent, about }];
  });
}

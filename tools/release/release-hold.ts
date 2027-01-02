import { isRecord } from '../lib/guards.ts';

/**
 * A maintainer's hold on the release pull request (T8213): the label `release: hold` keeps the release merge gate, the
 * merge itself and the slot's ci start off it until the label is taken off. A label acts at once, where a file on main
 * would need a merge both to set and to lift. It holds one pull request, so one release: release-hold.json is the
 * promote step's own list of released versions stable skips. Anything in an unexpected shape throws, so a caller never
 * reads an unreadable hold as none.
 */
export const HOLD_LABEL = 'release: hold';

/** Whether GitHub's label object is the hold label; GitHub keeps names unique whatever their case, so case is ignored. */
function isHoldLabel(label: unknown, what: string): boolean {
  const name = isRecord(label) ? label['name'] : undefined;
  if (typeof name !== 'string') throw new Error(`GitHub's ${what}.name is not a string`);
  return name.toLowerCase() === HOLD_LABEL;
}

/** Why a maintainer holds this pull request (GitHub's pull object or its list entry), or null when its labels hold nothing. */
export function labelHold(pull: unknown): string | null {
  const labels = isRecord(pull) ? pull['labels'] : undefined;
  if (!Array.isArray(labels)) throw new Error("GitHub's pull.labels is not a list");
  const list: readonly unknown[] = labels;
  const held = list.map((label, index) => isHoldLabel(label, `pull.labels[${index}]`)).includes(true);
  return held ? `a maintainer holds it with the label \`${HOLD_LABEL}\`: it goes on once the label is taken off` : null;
}

/** When the hold label was last taken off, from the pull request's issue events in any order, or null when it never was. */
export function holdLiftedAt(events: readonly unknown[]): Date | null {
  let lifted: Date | null = null;
  for (const [index, event] of events.entries()) {
    if (!isRecord(event)) throw new Error(`GitHub's issue events[${index}] is not an object`);
    if (event['event'] !== 'unlabeled' || !isHoldLabel(event['label'], `issue events[${index}].label`)) continue;
    const created = event['created_at'];
    const at = typeof created === 'string' ? new Date(created) : new Date(Number.NaN);
    if (Number.isNaN(at.getTime())) throw new Error(`GitHub's issue events[${index}].created_at is not a time`);
    if (lifted === null || at.getTime() > lifted.getTime()) lifted = at;
  }
  return lifted;
}

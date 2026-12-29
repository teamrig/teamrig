import { KIT_NAME } from '../core/home.ts';
import type { TimeZone } from '../core/zone.ts';
import type { CutOffNote } from '../restore/cut-off-note.ts';
import { cutOffWords } from '../restore/cut-off-words.ts';
import { costText, type WakeCost } from './decide.ts';

/**
 * The prompt and toast of a tab's resume after its turn stopped on the plan's usage limit (src/restore/limit-resume.ts
 * `decideLimitResume`): the work it was doing stopped mid-turn, and the limit has reset since.
 */

/** The stop's code, when its turn failed and the reset it waited for (undefined when unknown), as the prompt says them. */
export interface LimitResumeFacts {
  readonly code: string;
  readonly failAt: number;
  readonly resetAt: number | undefined;
}

/** `the limit reset at 18:00`, or `an hour has passed` when the reset was not known. */
function resetText(resume: LimitResumeFacts, zone: TimeZone): string {
  return resume.resetAt === undefined ? 'an hour has passed' : `the limit reset at ${zone.clock(new Date(resume.resetAt))}`;
}

/**
 * The prompt that sends the tab on: the limit and when its turn stopped on the team's clock, the reset, and what it
 * costs. A turn a wake had started stopped before its work block began, so the prompt names the start too. Hours may
 * have passed, and a tab reopened while held (a restart, a crash) got no continue prompt of its own (T6924), so it
 * re-checks what it left running first. `note` is the turn's cut-off note, for what it left.
 */
export function limitResumePrompt(session: string, resume: LimitResumeFacts, cost: WakeCost, zone: TimeZone, note: CutOffNote | undefined): string {
  return (
    `Your last turn stopped on the usage limit (${resume.code}) at ${zone.clock(new Date(resume.failAt))}, and ${resetText(resume, zone)}. ` +
    `${cutOffWords(note)} ` +
    'First re-check what that turn left running: if this tab was reopened since (a restart or a crash), its background jobs, monitors and wake-ups are gone. ' +
    `Then go on with that turn's work (if a wake started it: \`${KIT_NAME} start --session ${session}\`). ` +
    `This resume costs ${costText(cost)}.`
  );
}

/** The person's toast: the tab's turn sent on after the usage limit reset, and what it costs. */
export function limitResumeToast(resume: LimitResumeFacts, cost: WakeCost): string {
  return `${KIT_NAME} resumed this tab's turn that stopped on the usage limit (${resume.code}) (${costText(cost)})`;
}

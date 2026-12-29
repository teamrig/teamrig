/** git's refusal of a fetch whose remote ref another fetch of the same repo (another worktree) moved under it. */
const REF_RACE = /incorrect old value provided|cannot lock ref/i;

/**
 * `git fetch --quiet <args>`, run once more when it lost a race: every worktree of a clone shares its remote refs, so
 * a fetch in one fails when another moves the same ref at that moment. The other fetch already moved the ref, so one
 * more reads it (#1452, #782). Any other failure stands, and so does a second race.
 */
export function fetchRefs(git: (...args: string[]) => string, ...args: readonly string[]): void {
  try {
    git('fetch', '--quiet', ...args);
  } catch (error) {
    if (!REF_RACE.test(error instanceof Error ? error.message : String(error))) throw error;
    git('fetch', '--quiet', ...args);
  }
}

/**
 * The login GitHub gives a run that a workflow's own token started. Release-slot and release-merge dispatch other
 * workflows with that token, so any workflow on any branch that holds `actions: write` can do the same. No workflow ever
 * dispatches release-promote.yml or release.yml: those run by hand only from a person (T7001 step 4, T7142).
 */
export const WORKFLOW_TOKEN_ACTOR = 'github-actions[bot]';

const DISPATCH_EVENT = 'workflow_dispatch';

/**
 * Why a release step refuses its run, or undefined when it may go on. A run started any other way (a schedule, a push,
 * a workflow_run, or outside GitHub Actions) is never refused here. A run by hand is refused when the workflow's own
 * token started it: GITHUB_ACTOR names who dispatched it and stays on every re-run, GITHUB_TRIGGERING_ACTOR names who
 * started this attempt, so a person re-running a bot's dispatch is refused too. A dispatch that names neither is
 * refused, since who started it cannot be read.
 */
export function dispatchRefusal(env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (env['GITHUB_EVENT_NAME'] !== DISPATCH_EVENT) return undefined;
  const actors = [env['GITHUB_ACTOR'], env['GITHUB_TRIGGERING_ACTOR']];
  if (actors.some((actor) => actor === undefined || actor === '')) {
    return 'a run by hand needs GITHUB_ACTOR and GITHUB_TRIGGERING_ACTOR to say who started it; refused';
  }
  if (actors.includes(WORKFLOW_TOKEN_ACTOR)) {
    return `a run by hand that ${WORKFLOW_TOKEN_ACTOR} started or re-ran is refused: only a person dispatches a release`;
  }
  return undefined;
}

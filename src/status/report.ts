import { KIT_NAME } from '../core/home.ts';
import type { StepResult } from '../install/steps.ts';

/**
 * Where this tab stands in its team: bound to a session of the roster (and whether that session is the lead), not
 * bound to any, or unknown: doctor run from a plain terminal, or a config that does not load (its install step says so).
 */
export type StatusSeat = { readonly kind: 'bound'; readonly id: string; readonly session: string; readonly lead: boolean } | { readonly kind: 'unbound' } | { readonly kind: 'unknown' };

/** Where the project stands with teamrig: a team (with this tab's seat in it), no team yet, or a team pointer that cannot be read. */
export type StatusTeam = { readonly kind: 'team'; readonly team: string; readonly seat: StatusSeat } | { readonly kind: 'none' } | { readonly kind: 'broken'; readonly problem: string };

/**
 * What the human is told about teamrig, in one place, so the line a session opens with and `teamrig doctor` never
 * disagree (T6213): the running version, the AI CLI it runs in, the project's team and this tab's seat, and every
 * install step's live probe, then the team setup flow's checks (install/setup-steps.ts).
 */
export interface StatusReport {
  readonly version: string;
  readonly host: string;
  readonly team: StatusTeam;
  readonly install: readonly StepResult[];
  /** The setup flow's checks: none where there is no team, or its config does not load (an install step names that). */
  readonly setup: readonly StepResult[];
}

/** One thing that is wrong, with the one line that fixes it. */
export interface StatusProblem {
  readonly detail: string;
  readonly fix: string;
}

/** The install step that finds the team; its state is the report's `team`, so the summary never names it twice. */
const TEAM_STEP_ID = 'team';

/** How to bind a tab to its session: reading the inbox as that session marks the tab as it (cli/commands/hook-input.ts). */
function bindFix(command: string): string {
  return `say which session this tab is: ${command} inbox read --session <id>`;
}

/** The missing steps of `results`, each with its fix. */
function missingOf(results: readonly StepResult[]): StatusProblem[] {
  return results.flatMap((result): StatusProblem[] => (result.state.kind === 'missing' ? [{ detail: result.state.detail, fix: result.state.fix }] : []));
}

/** Every problem the report holds, in the order a person fixes them: install first, then the team, this tab, then the setup flow. */
export function statusProblems(report: StatusReport, command: string): StatusProblem[] {
  const install = missingOf(report.install.filter((result) => result.id !== TEAM_STEP_ID || report.team.kind === 'team'));
  const setup = missingOf(report.setup);
  const team = report.team;
  if (team.kind === 'broken') {
    return [...install, { detail: `this project's team pointer cannot be read: ${team.problem}`, fix: `${command} doctor` }, ...setup];
  }
  if (team.kind === 'team' && team.seat.kind === 'unbound') {
    return [...install, { detail: `this tab is no session of team ${team.team}`, fix: bindFix(command) }, ...setup];
  }
  return [...install, ...setup];
}

/** The install and setup probes that could not tell (a throw or a time-out): neither a pass nor a fault, so never "all checks pass". */
function incompleteOf(report: StatusReport): number {
  return [...report.install, ...report.setup].filter((result) => result.state.kind === 'unknown').length;
}

function teamPart(team: StatusTeam): string | undefined {
  switch (team.kind) {
    case 'none':
      return 'no team yet: ask "Set up a team to ..."';
    case 'broken':
      return undefined;
    case 'team': {
      const { seat } = team;
      const who = seat.kind === 'bound' ? (seat.lead ? ' · you are the lead' : ` · you are ${seat.session}`) : '';
      return `team ${team.team}${who}`;
    }
  }
}

function checksPart(report: StatusReport, problems: readonly StatusProblem[], command: string): string {
  const first = problems[0];
  if (first !== undefined) {
    const more = problems.length === 1 ? '' : `; ${problems.length - 1} more: ${command} doctor`;
    return `${problems.length} problem(s): ${first.detail}; fix: ${first.fix}${more}`;
  }
  const incomplete = incompleteOf(report);
  return incomplete === 0 ? 'all checks pass' : `${incomplete} check(s) could not tell: ${command} doctor`;
}

/**
 * The report as the one line a session opens with, the first line of `teamrig doctor` too:
 * `teamrig 0.5.0 active · Codex CLI · team web · you are the lead · all checks pass`, and when something is wrong,
 * how many problems, the first with its fix, and doctor for the rest.
 */
export function statusSummary(report: StatusReport, command: string): string {
  const problems = statusProblems(report, command);
  const parts = [`${KIT_NAME} ${report.version} active`, report.host, teamPart(report.team), checksPart(report, problems, command)];
  return parts.filter((part): part is string => part !== undefined).join(' · ');
}

/** The report for `teamrig doctor`: the summary line, then each problem on its own line with its fix. */
export function statusLines(report: StatusReport, command: string): string[] {
  const problems = statusProblems(report, command);
  return [`STATUS ${statusSummary(report, command)}`, ...problems.map((problem) => `  PROBLEM ${problem.detail}; fix: ${problem.fix}`)];
}

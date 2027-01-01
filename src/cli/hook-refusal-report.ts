import { roleHolderOf } from '../config/roster.ts';
import type { PromptsConfig } from '../config/types.ts';
import { KIT_NAME } from '../core/home.ts';
import { SecretScanner } from '../core/secrets.ts';
import { callShownOf, refusalLine, type RefusalFacts } from '../hooks/refusal-line.ts';
import type { CallRefusal } from '../hooks/call-refusal.ts';
import { JsonlEventLog } from '../register/store.ts';
import { sessionScopeOf, teamScopeOf, type SessionScope } from './commands/hook-input.ts';
import { postToHolder, sessionNameOn } from './holder-team.ts';
import { hooksOf } from './host.ts';
import type { CliRuntime } from './runtime.ts';

/** Whether the team sends its hook refusals to the security reviewer: only while asks are refused, when no person reads them. */
export function refusalTriageOn(prompts: PromptsConfig): boolean {
  return prompts.hookAsks === 'refuse' && prompts.refusalTriage === 'on';
}

/** The ids of the tasks `session` has in progress. */
async function tasksInProgress(runtime: CliRuntime, scope: SessionScope): Promise<readonly string[]> {
  const { state } = await new JsonlEventLog(runtime.files, scope.kit.paths.events).read();
  return [...state.tasks.values()].filter((task) => task.owner === scope.id && task.status === 'in-progress').map((task) => task.id);
}

/**
 * Posts one silent inbox line (no wake) to the team's security reviewer [roles.securityReviewer] for a hook's refusal
 * of a tool call, naming the session, its tasks in progress, the masked command and the guard's reason, for security
 * to judge safe or a false flag. It posts nothing outside a team, without a loaded config, while asks are on, with
 * `prompts.refusalTriage: off`, with no reviewer, or for the reviewer's own call, which it already read. The command
 * and the reason are masked as a hook log masks them, so the inbox never refuses them as a secret. It never writes to
 * stdout: the hook's answer is all the host may read there. The input is read by the host's bridge, the event
 * `--host-event` named included; one it cannot read (the input gate's refusal) still goes, from the folder the
 * hook runs in, with no session, tool or call named. Each post is a line of its own, so a run that may not act once
 * (`CliRuntime.mayActOnce`) posts none.
 */
export async function reportRefusal(runtime: CliRuntime, input: string, refusal: CallRefusal): Promise<void> {
  const event = hooksOf(runtime).parse(input, runtime.hostEvent);
  const team = await teamScopeOf(runtime, event?.cwd);
  if (team === undefined || !refusalTriageOn(team.config.prompts)) {
    return;
  }
  const name = team.kit.paths.team;
  const reviewer = roleHolderOf(team.config.roles, 'securityReviewer', name);
  if (reviewer === undefined) {
    return;
  }
  const scope = await sessionScopeOf(runtime, team, event?.session);
  if (scope !== undefined && reviewer.team === name && reviewer.id === scope.id) {
    return;
  }
  const named = (id: string): string => sessionNameOn(reviewer.team, name, id);
  const tasks = scope === undefined ? [] : await tasksInProgress(runtime, scope);
  const facts: RefusalFacts = {
    refusal,
    session: scope === undefined ? undefined : named(scope.id),
    tasks: tasks.map(named),
    tool: event?.call?.name,
    call: event?.call === undefined ? undefined : callShownOf(event.call),
    lead: named(team.config.roles.lead),
  };
  const scanner = new SecretScanner(team.config.register.secretPatterns);
  if (!runtime.mayActOnce()) {
    return;
  }
  await postToHolder(runtime, team, reviewer, { from: KIT_NAME, text: refusalLine(facts, scanner) });
}

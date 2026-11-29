import { isDefaultModel } from '../config/launch.ts';
import type { LaunchConfig, LaunchRestriction } from '../config/types.ts';
import type { SessionStart, StartRestrictions } from '../ports/host/index.ts';

/**
 * What a launch asks of the host's session launcher: the session's settings and restriction with what this start adds
 * to them. The `default` model is teamrig's own config word for "the host's", which no host knows, so it names no
 * model here and the host keeps its own; the launcher spells every flag.
 */
export function sessionStartOf(
  settings: LaunchConfig,
  restriction: LaunchRestriction,
  rest: Omit<SessionStart, 'model' | 'effort' | 'sandbox' | 'approval' | 'network'>,
): SessionStart {
  const { model, effort } = settings;
  const { sandbox, approval, network } = restriction;
  return { ...rest, model: isDefaultModel(model) ? undefined : model, effort, sandbox, approval, network };
}

/**
 * The parts of `restriction` a host whose launcher passes `passes` cannot pass, in words (`sandbox read-only`), empty
 * when it passes them all. A start with one left is refused: run on the host's own config, the session could run
 * looser than its team asked (T6012).
 */
export function unpassedRestriction(restriction: LaunchRestriction, passes: StartRestrictions | undefined): readonly string[] {
  const { sandbox, approval, network } = restriction;
  return [
    ...(sandbox === undefined || passes?.sandboxes.includes(sandbox) === true ? [] : [`sandbox ${sandbox}`]),
    ...(approval === undefined || passes?.approvals.includes(approval) === true ? [] : [`approval ${approval}`]),
    ...(network === undefined || passes?.network === true ? [] : [`network ${network ? 'on' : 'off'}`]),
  ];
}

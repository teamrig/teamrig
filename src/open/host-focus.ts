import { errorMessage } from '../core/guards.ts';
import { plainLine } from '../core/printable.ts';
import type { PaneAnswer } from '../plugin-api/index.ts';
import type { SessionFocus } from './focus.ts';
import { recordedHost, shownPane, type HostOpenDeps } from './host-open.ts';
import type { HostSession } from './host-panes.ts';

/** What came of a focus by the record: `elsewhere` when no pane of the session is left in a host, with why. */
export type HostedFocus = SessionFocus | { readonly kind: 'elsewhere'; readonly reasons: readonly string[] };

const none = (why: string): HostedFocus => ({ kind: 'none', reasons: [why] });

/**
 * Brings the pane the record names for a session to the front, through the host that opened it and by the id that host
 * gave it: never by a title, which any pane of a host may carry. A session whose last open got no answer has a pane
 * whose id is not known, so nothing is sent for it.
 */
export async function focusHosted(deps: Pick<HostOpenDeps, 'hostOf' | 'timeText'>, held: HostSession): Promise<HostedFocus> {
  const { attempt, pane } = held;
  if (attempt !== undefined) {
    const host = plainLine(attempt.host);
    return none(`which pane of the terminal host ${host} it has is not known, as an open of it at ${deps.timeText(attempt.at)} got no answer; look for it in ${host}`);
  }
  if (pane === undefined) {
    return { kind: 'elsewhere', reasons: [] };
  }
  const label = shownPane(pane);
  let answer: PaneAnswer;
  try {
    const host = await recordedHost(deps, pane);
    if (host.kind === 'unreached') {
      return none(`nothing was sent for ${label}: ${host.why}`);
    }
    answer = await host.port.focus(pane.pane);
  } catch (error) {
    return none(`${label}: ${errorMessage(error)}`);
  }
  switch (answer.kind) {
    case 'done':
      return { kind: 'focused', label };
    case 'selected':
      return { kind: 'behind', label, by: 'the system' };
    case 'gone':
      return { kind: 'elsewhere', reasons: [`${label} is no longer there`] };
    case 'unserved':
      return none(`the terminal host ${plainLine(pane.host)} brings no pane to the front; look there for pane ${plainLine(pane.pane)}`);
    case 'failed':
      return none(`${label}: ${answer.why}`);
  }
}

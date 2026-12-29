import type { KitConfig } from '../config/types.ts';
import { errorMessage } from '../core/guards.ts';
import { KIT_NAME } from '../core/home.ts';
import { plainLine } from '../core/printable.ts';
import type { ReachedHost } from '../open/host-open.ts';
import type { ListAnswer, ListedPane } from '../plugin-api/index.ts';
import { hostPanesOf, recordedPanesOf } from './host-panes.ts';
import { hostOpenDepsOf } from './host-sessions.ts';
import type { Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/** How many panes one line names; a host may hold any number that are the person's own. */
const NAMED_MAX = 5;

/** How much of a listed pane's id a line shows: an id teamrig did not record may be any text. */
const ID_SHOWN = 40;

/** The hosts the team's sessions open in or have a pane in, each once. */
async function usedHostsOf(runtime: CliRuntime, kit: Pick<Kit, 'paths'>, config: KitConfig): Promise<readonly string[]> {
  const record = await hostPanesOf(runtime, kit.paths).read();
  const recorded = record.kind === 'read' ? [...record.sessions.values()].flatMap(({ pane, attempt }) => [pane?.host, attempt?.host]) : [];
  return [...new Set([config.open.terminalHost, ...recorded])].filter((name) => name !== undefined);
}

function unrecordedText(name: string, panes: readonly ListedPane[]): string {
  const named = panes.slice(0, NAMED_MAX).map(({ pane, state }) => `${plainLine(pane.slice(0, ID_SHOWN))} (${state})`);
  const more = panes.length > NAMED_MAX ? ` and ${panes.length - NAMED_MAX} more` : '';
  return `terminal host ${plainLine(name)}: ${panes.length} pane(s) no team's record names: ${named.join(', ')}${more}; ${KIT_NAME} neither focuses nor closes them`;
}

/**
 * A line for each outside terminal host the team uses that has panes no team's record names, as an open with no answer
 * may leave one. They are only named, never taken for a session's: what a host lists is its own word. A host that
 * serves no `list` gets no line, one no longer pinned is not asked. The records are read after the host answered, so a
 * pane that opened meanwhile is in them.
 */
export async function unrecordedPaneLines(runtime: CliRuntime, kit: Pick<Kit, 'paths'>, config: KitConfig): Promise<readonly string[]> {
  const deps = hostOpenDepsOf(runtime, kit.paths, config);
  const lines: string[] = [];
  for (const name of await usedHostsOf(runtime, kit, config)) {
    const failed = (why: string): string => `terminal host ${plainLine(name)}: its panes could not be compared with the records: ${plainLine(why)}`;
    let host: ReachedHost | undefined;
    let answer: ListAnswer;
    try {
      host = await deps.hostOf(name);
      if (host === undefined) {
        continue;
      }
      answer = await host.port.list();
    } catch (error) {
      lines.push(failed(errorMessage(error)));
      continue;
    }
    if (answer.kind === 'failed') {
      lines.push(failed(answer.why));
    }
    if (answer.kind !== 'listed' || answer.panes.length === 0) {
      continue;
    }
    const recorded = await recordedPanesOf(runtime);
    if (recorded.kind === 'unknown') {
      lines.push(failed(recorded.why));
      continue;
    }
    // Another team may pin the same host under a name of its own.
    const { path } = host;
    const unrecorded = answer.panes.filter(({ pane }) => !recorded.panes.some((known) => known.pane === pane && (known.host === name || known.path === path)));
    if (unrecorded.length > 0) {
      lines.push(unrecordedText(name, unrecorded));
    }
  }
  return lines;
}

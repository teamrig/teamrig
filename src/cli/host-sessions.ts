import { join } from 'node:path';
import { terminalHostsDir } from '../composition/terminal-host-pins.ts';
import { sessionTerminalOf } from '../config/launch.ts';
import type { KitConfig, TerminalChoice } from '../config/types.ts';
import { privacyProblem, type FolderPrivacyVerdict } from '../core/folder-privacy.ts';
import { HOST_TOKENS, HOST_TOKENS_LOCK, type TeamPaths } from '../core/home.ts';
import { plainLine } from '../core/printable.ts';
import type { HostOpenDeps } from '../open/host-open.ts';
import type { HostPanesRead } from '../open/host-panes.ts';
import { HostTokens } from '../open/host-tokens.ts';
import { fileLockOf } from './file-locks.ts';
import { HOST_RECORD_TIMINGS, hostPanesOf } from './host-panes.ts';
import { teamZone } from './kit.ts';
import { hostPinOf } from './open-host-check.ts';
import type { CliRuntime } from './runtime.ts';

/** Why a kit home keeps no wake token, with the lines that make an open one private; undefined for a private one. */
function kitHomeProblem(verdict: FolderPrivacyVerdict): string | undefined {
  if (verdict.kind === 'private') {
    return undefined;
  }
  const problem = privacyProblem(verdict);
  return verdict.kind === 'open' ? `${problem}; to make it private: ${verdict.fix.join(' && ')}` : problem;
}

/** What an open, a focus or a close of a team's session in an outside terminal host works with, on the runtime's ports. */
export function hostOpenDepsOf(runtime: CliRuntime, paths: Pick<TeamPaths, 'kitHome' | 'team' | 'hostPanes' | 'hostPanesLock'>, config: Pick<KitConfig, 'terminalHosts' | 'timeZone'>): HostOpenDeps {
  const zone = teamZone(config, runtime);
  return {
    panes: hostPanesOf(runtime, paths),
    tokens: new HostTokens(runtime.hostTokenFile(join(paths.kitHome, HOST_TOKENS)), fileLockOf(runtime, join(paths.kitHome, HOST_TOKENS_LOCK), HOST_RECORD_TIMINGS), async () =>
      kitHomeProblem(await runtime.folderPrivacy.judge(paths.kitHome)),
    ),
    clock: runtime.clock,
    newId: () => runtime.newId(),
    listProcesses: () => runtime.sessionProcesses.list(),
    hostOf: async (name) => {
      const pin = hostPinOf(config.terminalHosts, name);
      return pin === undefined
        ? undefined
        : { path: 'path' in pin ? pin.path : pin.manifest, port: await runtime.terminalHosts.port(terminalHostsDir(paths.kitHome, paths.team), pin) };
    },
    timeText: (at) => zone.weekdayMinute(new Date(at)),
  };
}

/**
 * The outside terminal host session `id` has its pane in, or would open in, as a line names it; undefined for a session
 * of this system's terminals. A record that does not read may hold the session, so it counts as one. `asked` is the
 * terminal a command names (`--terminal`), which wins over the team's host and not over a pane there is.
 */
export function hostPlaceOf(record: HostPanesRead, config: KitConfig, id: string, asked?: TerminalChoice): string | undefined {
  if (record.kind === 'unreadable') {
    return `a terminal host that is not known, as ${plainLine(record.why)}`;
  }
  const held = record.sessions.get(id);
  const host = held?.pane?.host ?? held?.attempt?.host ?? sessionTerminalOf(config, id, asked).terminalHost;
  return host === undefined ? undefined : `the terminal host ${plainLine(host)}`;
}

import type { CliRuntime } from '../cli/runtime.ts';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import { NO_INSTALL_MARK } from '../kit/install-mark.ts';
import { NO_POSIX_MODES } from '../core/private-folder.ts';
import { MemoryLauncherFiles } from './memory-launcher-files.ts';
import { SHIPPED_HOST, SHIPPED_REPO_GLOBS, shippedHost } from './host.ts';
import { FakeFolderSignals } from './fake-folder-signals.ts';
import { FakeFolderPrivacy } from './fake-folder-privacy.ts';
import { FakeServe, givenAtStart } from './fake-serve.ts';
import { FakePluginStore } from './fake-plugin-store.ts';
import { quietRestore } from './fake-restore.ts';
import { FakeSessionProcesses } from './fake-session-processes.ts';
import { FakeShell } from './fake-shell.ts';
import { FakeStepHandoff } from './fake-step-handoff.ts';
import { MemoryTranscripts } from './memory-transcripts.ts';
import { PACKAGES_NOT_INSTALLED } from '../overlay/overlay-ports.ts';
import { FakeHostTerminal } from './fake-pty.ts';
import { FakeTerminal } from './fake-terminal.ts';
import { FakeTerminalModes } from './fake-terminal-modes.ts';
import { FakeFolderRunner } from './fake-folder-runner.ts';

/** The machine a run works on: the AI CLI host and its sessions, the operating system, its programs and stdin. */
export type HostWorld = Pick<
  CliRuntime,
  | 'readStdin'
  | 'readLine'
  | 'interactive'
  | 'platform'
  | 'host'
  | 'shippedHosts'
  | 'processes'
  | 'stepHandoff'
  | 'terminalModes'
  | 'overlay'
  | 'serve'
  | 'sessionProcesses'
  | 'shell'
  | 'probe'
  | 'pluginStore'
  | 'self'
  | 'transcripts'
  | 'requirements'
  | 'restore'
  | 'kitTree'
  | 'installMark'
  | 'privateFolder'
  | 'launcherFiles'
  | 'folderPrivacy'
  | 'idleSleep'
  | 'every'
  | 'releasedUi'
  | 'folderSignals'
>;

/**
 * The machine when a run does not care about it: `stdin` on stdin, a terminal a person types in, and a Linux host with no programs or folders and an
 * empty plugin store, so nothing starts and no session process runs, a shell command prints nothing and exits 0, its
 * requirements check finds nothing missing, there are no transcripts, and a time limit's wait never ends (and holds
 * no timer), so no limit is reached.
 */
export function quietHost(stdin: string): HostWorld {
  // A question's answers come from the same stdin, a line each, then its end.
  const lines = stdin === '' ? [] : stdin.split('\n');
  return {
    readStdin: async () => stdin,
    readLine: async () => lines.shift(),
    interactive: true,
    platform: 'linux',
    host: SHIPPED_HOST,
    shippedHosts: { [DEFAULT_HOST]: shippedHost(SHIPPED_HOST, SHIPPED_REPO_GLOBS) },
    processes: {
      start: async () => ({ kind: 'missing' }),
      run: async () => ({ kind: 'missing' }),
      runHidden: async () => ({ kind: 'missing' }),
      startHidden: async () => ({ kind: 'missing' }),
    },
    stepHandoff: new FakeStepHandoff({ kind: 'none' }),
    terminalModes: new FakeTerminalModes(),
    // No packages installed, so a run goes plain and its terminal exits 0; no install program can start.
    overlay: { packages: async () => PACKAGES_NOT_INSTALLED, host: new FakeHostTerminal(), plain: new FakeTerminal(true), runner: new FakeFolderRunner().run },
    // A socket held in memory, no recorded service, a browser that opens nothing real.
    serve: givenAtStart(new FakeServe().ports),
    sessionProcesses: new FakeSessionProcesses(),
    shell: new FakeShell(),
    probe: { kind: async () => 'none' },
    pluginStore: new FakePluginStore(),
    self: { node: '/usr/bin/node', script: '/opt/teamrig/dist/cli/main.js', execArgv: [] },
    transcripts: new MemoryTranscripts(),
    requirements: { problems: async () => [] },
    restore: quietRestore(),
    // The quiet client at /opt/teamrig has no integrity list, so a session start never reaches a copy.
    kitTree: {
      copyFolder: async () => {
        throw new Error('a quiet run copies no folder');
      },
      removeFolder: async () => undefined,
    },
    installMark: NO_INSTALL_MARK,
    // No POSIX modes to set, so a run's kit home stays as its spec wrote it.
    privateFolder: NO_POSIX_MODES,
    // An empty kit home: the speed cache's seed finds no launcher and writes nothing.
    launcherFiles: new MemoryLauncherFiles(),
    // Every folder is the user's alone, so a serve start records itself.
    folderPrivacy: new FakeFolderPrivacy(),
    idleSleep: () => new Promise<void>(() => undefined),
    // A repeating timer that never ticks, as in a run shorter than its interval.
    every: () => () => undefined,
    // No released task UI, so the setup check never asks a spec to install one it cannot.
    releasedUi: undefined,
    // No folder can be watched, so `teamrig events` looks every second and a spec's change shows at the next wait.
    folderSignals: new FakeFolderSignals(() => false),
  };
}

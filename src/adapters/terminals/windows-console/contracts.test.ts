import { bind, TERMINAL_CONTRACT, type ShownPane, type TerminalWorld } from '../../../conformance/index.ts';
import type { RunOutcome, RunRequest, StartOutcome, StartRequest, TerminalProcesses } from '../../../plugin-api/index.ts';
import { describeContracts } from '../../../testing/contracts.ts';
import { terminalDeps } from '../../../testing/adapter-deps.ts';
import { declaration } from './declaration.ts';
import { windowsConsolePort } from './port.ts';

/** The one line cmd is handed after `/c`: `start`, the title, the folder, then the command, each quoted. */
const START_LINE = /^"start "([^"]*)" \/d "([^"]*)"((?: "[^"]*")*)"$/u;

/** The command's arguments as the program reads them back: unquoted, a doubled trailing run of backslashes halved. */
function argvOf(quoted: string): readonly string[] {
  return [...quoted.matchAll(/"([^"]*)"/gu)].map(([, arg = '']) => arg.replace(/(\\+)\1$/u, '$1'));
}

/** The Windows console, faked: cmd's own line read back as cmd and the program read it. */
class FakeWindowsConsole implements TerminalProcesses {
  private readonly shown: ShownPane[] = [];

  async start(request: StartRequest): Promise<StartOutcome> {
    const [, title, folder, command] = START_LINE.exec(request.args.at(-1) ?? '') ?? [];
    if (request.command !== 'C:\\Windows\\System32\\cmd.exe' || request.verbatim !== true || title === undefined || folder === undefined || command === undefined) {
      return { kind: 'failed', error: `fake Windows console cannot read ${request.args.join(' ')}` };
    }
    this.shown.push({ pane: title, title, folder, argv: argvOf(command), window: undefined });
    return { kind: 'started', end: 'exited' };
  }

  async run(request: RunRequest): Promise<RunOutcome> {
    return { kind: 'failed', error: `the Windows console port runs nothing, yet ran ${request.command}` };
  }

  async runHidden(request: RunRequest): Promise<RunOutcome> {
    return { kind: 'failed', error: `the Windows console port runs nothing, yet ran ${request.command} with no window` };
  }

  world(): TerminalWorld {
    return {
      panes: () => [...this.shown],
      front: () => this.shown.at(-1)?.pane,
      put: () => undefined,
      openByHand: (title: string) => {
        this.shown.push({ pane: title, title, folder: 'C:\\Users\\someone', argv: [], window: undefined });
        return title;
      },
      wakes: () => [],
      restarts: () => [],
    };
  }
}

describeContracts({
  side: 'terminal',
  declaration,
  bound: [
    bind({
      contract: TERMINAL_CONTRACT,
      make: () => {
        const terminal = new FakeWindowsConsole();
        return { port: windowsConsolePort(terminalDeps({ platform: 'win32', processes: terminal })), world: terminal.world() };
      },
    }),
  ],
});

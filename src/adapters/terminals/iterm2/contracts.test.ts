import { bind, TERMINAL_CONTRACT, type ShownPane, type TerminalWorld } from '../../../conformance/index.ts';
import type { RunOutcome, RunRequest, StartOutcome, StartRequest, TerminalProcesses } from '../../../plugin-api/index.ts';
import { describeContracts } from '../../../testing/contracts.ts';
import { terminalDeps } from '../../../testing/adapter-deps.ts';
import { declaration } from './declaration.ts';
import { iterm2Port } from './port.ts';

/** The POSIX shell words of `cd '<folder>' && '<arg>' ...`, each single-quoted as shellCommand writes them. */
function shellWords(text: string): readonly string[] | undefined {
  const match = /^cd ('(?:[^']|'\\'')*') && (.*)$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const words = [...`${match[1]} ${match[2]}`.matchAll(/'((?:[^']|'\\'')*)'/g)].map((word) => (word[1] ?? '').replaceAll("'\\''", "'"));
  return words.length >= 2 ? words : undefined;
}

/** iTerm2 itself, faked: the tab osascript opens, read from its run arguments, the command's shell text then the title. */
class FakeITerm implements TerminalProcesses {
  private readonly shown: ShownPane[] = [];

  async start(request: StartRequest): Promise<StartOutcome> {
    const title = request.args.at(-1);
    const words = request.command === 'osascript' ? shellWords(request.args.at(-2) ?? '') : undefined;
    const [folder, ...argv] = words ?? [];
    if (folder === undefined || title === undefined || !request.args.includes('write text (item 1 of argv)') || !request.args.includes('set name to (item 2 of argv)')) {
      return { kind: 'failed', error: `fake iTerm2 cannot read ${request.args.join(' ')}` };
    }
    this.shown.push({ pane: title, title, folder, argv, window: undefined });
    return { kind: 'started', end: 'exited' };
  }

  async run(request: RunRequest): Promise<RunOutcome> {
    return { kind: 'failed', error: `the iTerm2 port runs nothing, yet ran ${request.command}` };
  }

  async runHidden(request: RunRequest): Promise<RunOutcome> {
    return { kind: 'failed', error: `the iTerm2 port runs nothing, yet ran ${request.command} with no window` };
  }

  world(): TerminalWorld {
    return {
      panes: () => [...this.shown],
      front: () => this.shown.at(-1)?.pane,
      put: () => undefined,
      openByHand: (title: string) => {
        this.shown.push({ pane: title, title, folder: '/work', argv: [], window: undefined });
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
        const terminal = new FakeITerm();
        return { port: iterm2Port(terminalDeps({ platform: 'darwin', processes: terminal })), world: terminal.world() };
      },
    }),
  ],
});

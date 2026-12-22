import type { TerminalModes } from '../open/terminal-reset.ts';

/** Terminal modes that count each reset, so a spec sees when a run turned them off. */
export class FakeTerminalModes implements TerminalModes {
  resets = 0;

  reset(): void {
    this.resets += 1;
  }
}

import type { FoundVersion, HostServes, HostVersion, TerminalHostOps } from '../composition/terminal-host-repin.ts';
import type { PinnedHost, TerminalHostPin } from '../config/types.ts';
import { nothingTerminal } from '../conformance/index.ts';
import type { TerminalPort } from '../plugin-api/index.ts';

/** Pinned hosts' files and answers as a spec sets them, with every run and prune kept. */
export class FakeTerminalHosts implements TerminalHostOps {
  /** What the host's own files are now. */
  now: FoundVersion = { kind: 'refused', why: 'its manifest is not there' };
  answer: HostServes = { kind: 'failed', why: 'the fake host answers nothing' };
  /** The versions kept by sha256; a pin of any other is known by its hash alone. */
  readonly kept = new Map<string, HostVersion>();
  readonly ran: { readonly dir: string; readonly pin: TerminalHostPin }[] = [];
  readonly pruned: { readonly dir: string; readonly keep: readonly string[] }[] = [];
  /** Runs while a host is asked, as a change made by another process would. */
  whileServing: () => Promise<void> = async () => undefined;
  pruneError: Error | undefined;
  /** The terminal each pinned host is, every one the same. */
  terminal: TerminalPort = nothingTerminal().port;
  /** The pins a port was made for. */
  readonly ported: { readonly dir: string; readonly pin: TerminalHostPin }[] = [];

  async port(dir: string, pin: TerminalHostPin): Promise<TerminalPort> {
    this.ported.push({ dir, pin });
    return this.terminal;
  }

  async found(_pin: PinnedHost): Promise<FoundVersion> {
    return this.now;
  }

  async pinned(_dir: string, pin: PinnedHost): Promise<HostVersion> {
    const kept = this.kept.get(pin.sha256);
    return kept === undefined ? { pin } : { ...kept, pin };
  }

  async serves(dir: string, pin: TerminalHostPin): Promise<HostServes> {
    this.ran.push({ dir, pin });
    await this.whileServing();
    return this.answer;
  }

  async prune(dir: string, keep: ReadonlySet<string>): Promise<void> {
    this.pruned.push({ dir, keep: [...keep].sort() });
    if (this.pruneError !== undefined) {
      throw this.pruneError;
    }
  }
}

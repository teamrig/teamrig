import type { TerminalHostPin } from '../config/types.ts';
import type { UnownedWarning } from './unowned.ts';

type Pins = Readonly<Record<string, TerminalHostPin>>;

/** The team's pin of the host named `name`, by its own keys only, so a name such as `constructor` never reads the prototype. */
export function hostPinOf(hosts: Pins, name: string): TerminalHostPin | undefined {
  return Object.entries(hosts).find(([key]) => key === name)?.[1];
}

/**
 * For `check`: why the team's sessions would not open in the outside terminal host `open.terminalHost` names, said
 * before anyone opens one. HOST-UNPINNED, no pin of that name; HOST-NO-OPEN, the version pinned does not serve `open`;
 * and as a note, HOST-SERVES-UNKNOWN, a pin older than the list of requests a pin keeps. It reads the pin alone: an open
 * goes by the host's own answer at the time. Its key names the host, so it is told once while it stands.
 */
export function openHostWarnings(named: string | undefined, hosts: Pins): UnownedWarning[] {
  const text = named === undefined ? undefined : openHostText(named, hostPinOf(hosts, named));
  return text === undefined ? [] : [{ key: `open-host ${named}`, source: 'the terminal host check [open.terminalHost]', text, names: ['open.terminalHost'] }];
}

function openHostText(name: string, pin: TerminalHostPin | undefined): string | undefined {
  if (pin === undefined) {
    return `HOST-UNPINNED ${name}: open.terminalHost names it, but terminalHosts pins no host of that name, so no session opens in it: the owner pins it there, or changes open.terminalHost`;
  }
  if (pin.serves === undefined) {
    return `HOST-SERVES-UNKNOWN ${name}: open.terminalHost names it, and its pin is older than the list of requests a pin keeps, so whether it serves open is not known here; nothing is wrong with the pin: teamrig owner pin ${name}, the owner's to run, records the list`;
  }
  return pin.serves.includes('open')
    ? undefined
    : `HOST-NO-OPEN ${name}: open.terminalHost names it, but the version pinned does not serve open, so no session opens in it: the owner pins a version that does (teamrig owner pin ${name}), or changes open.terminalHost`;
}

/**
 * Why session `id`, shown as `shown`, does not open: the team pins no outside terminal host `named`. It is refused
 * rather than quietly placed elsewhere, with what opens it now.
 */
export function unpinnedHostRefusal(shown: string, id: string, named: string): string {
  return `${shown} was not opened: open.terminalHost names ${named}, and terminalHosts pins no host of that name; teamrig open ${id} --terminal auto opens it in a terminal of this system, as launch.${id}.terminal does each time`;
}

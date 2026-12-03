// What `teamrig run` starts an AI CLI through (docs/design/overlay.md, T6118): the overlay's packages, the person's
// terminal it draws over, and the plain terminal the AI CLI runs in when the overlay is off. Until the delivery step
// installs the packages and checks the folder's integrity, the production source loads nothing from any folder: it
// answers that the packages are not installed, and every run goes plain.
import type { Terminal } from '../core/terminal.ts';
import type { PackagesLoad } from './packages.ts';
import type { HostTerminal } from './pass-through.ts';

export interface OverlayPorts {
  /** The overlay's packages, or the one line saying why they are not there. */
  packages(): Promise<PackagesLoad>;
  /** The person's own terminal, which the overlay draws over. */
  readonly host: HostTerminal;
  /** The person's own terminal as a plain program runs in it, for a run with the overlay off. */
  readonly plain: Terminal;
}

/** The packages' answer until the delivery step lands: none is loaded, so the overlay stays off. */
export const PACKAGES_NOT_INSTALLED: PackagesLoad = { kind: 'missing', why: 'its packages are not installed yet' };

/** The production packages source until the delivery step lands: it loads nothing from any folder. */
export async function packagesNotInstalled(): Promise<PackagesLoad> {
  return PACKAGES_NOT_INSTALLED;
}

// What `teamrig run` starts an AI CLI through (docs/design/overlay.md, T6118): the overlay's packages, the person's
// terminal it draws over, and the plain terminal the AI CLI runs in when the overlay is off; and the runner
// `teamrig overlay install` installs those packages with.
import type { Terminal } from '../core/terminal.ts';
import type { FolderRunner } from './folder-runner.ts';
import type { PackagesLoad } from './packages.ts';
import type { HostTerminal } from './pass-through.ts';

export interface OverlayPorts {
  /** The overlay's packages, or the one line saying why they are not there. */
  packages(): Promise<PackagesLoad>;
  /** The person's own terminal, which the overlay draws over. */
  readonly host: HostTerminal;
  /** The person's own terminal as a plain program runs in it, for a run with the overlay off. */
  readonly plain: Terminal;
  /** Runs npm and the load check in the install's staging folder, for `teamrig overlay install`. */
  readonly runner: FolderRunner;
}

/** Why the overlay is off where nothing is installed. */
export const NOT_INSTALLED_WHY = 'its packages are not installed; run `teamrig overlay install --yes`';

/** The packages' answer where nothing is installed: the overlay stays off until the person installs it. */
export const PACKAGES_NOT_INSTALLED: PackagesLoad = { kind: 'missing', why: NOT_INSTALLED_WHY };

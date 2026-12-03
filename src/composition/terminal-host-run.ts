import { basename, dirname, join } from 'node:path';
import { keptManifestPath } from '../adapters/terminals/protocol/bundle-stage.ts';
import type { CheckedBundle, ReadBundleFile } from '../adapters/terminals/protocol/bundle.ts';
import { bundleTransport } from '../adapters/terminals/protocol/bundle.ts';
import { askCapabilities, type Known, type Transport } from '../adapters/terminals/protocol/client.ts';
import { pinnedTransport, type PinnedRunPorts } from '../adapters/terminals/protocol/spawn.ts';
import type { PinnedHost, TerminalHostPin } from '../config/types.ts';
import type { OneFileRead } from './terminal-host-pins.ts';

/** What a pinned host's run uses of the system. */
export interface HostRunPorts extends Pick<PinnedRunPorts, 'run' | 'env'> {
  readonly read: ReadBundleFile;
  /**
   * Reads a host of one file whole, as `teamrig check` judges its pin (`hostPinChanges`): through a link, and past the
   * cap of a bundle's files, so a pin is run, re-pinned and checked on the same bytes.
   */
  readonly readFile: OneFileRead;
  /** The stages of the copies in a team's folder of them. */
  readonly stageFile: (dir: string) => PinnedRunPorts['stage'];
  readonly stageBundle: (dir: string) => (bundle: CheckedBundle) => Promise<string>;
  readonly node: string;
  readonly platform: NodeJS.Platform;
}

/** A pin and the read of its files: the host's own folder, or for a rolled-back pin the team's copy in `dir`. */
export interface HostSource {
  readonly pin: PinnedHost;
  readonly read: ReadBundleFile;
}

/**
 * Where a pin's files are read. A rolled-back pin's folder holds newer files, so the copy staged for it is read in its
 * place, checked against the pin like any other: the manifest kept beside the copy, and the files in it.
 */
export function pinnedSource(dir: string, pin: TerminalHostPin, read: ReadBundleFile): HostSource {
  if (pin.staged !== true) {
    return { pin, read };
  }
  const folder = join(dir, pin.sha256);
  if ('path' in pin) {
    return { pin: { path: join(folder, basename(pin.path)), sha256: pin.sha256, args: pin.args }, read };
  }
  const kept = keptManifestPath(dir, pin.sha256);
  const manifest = basename(pin.manifest);
  // A manifest holds its own bytes' hash nowhere, so no file it lists has its name.
  return { pin, read: (_root, path, cap) => (path === manifest ? read(dirname(kept), basename(kept), cap) : read(folder, path, cap)) };
}

/** The transport to a pinned host; what it runs is the checked copy in `dir`. */
export function hostTransport(dir: string, pin: TerminalHostPin, ports: HostRunPorts): Transport {
  const source = pinnedSource(dir, pin, ports.read);
  if ('manifest' in source.pin) {
    return bundleTransport(source.pin, { read: source.read, stage: ports.stageBundle(dir), run: ports.run, env: ports.env, node: ports.node, platform: ports.platform });
  }
  return pinnedTransport(source.pin, {
    read: async (path) => await ports.readFile(path),
    stage: ports.stageFile(dir),
    run: ports.run,
    env: ports.env,
  });
}

/** What a pinned host serves: it runs the pin's files once, for its capabilities, on the rules of any run. */
export function hostCapabilities(dir: string, pin: TerminalHostPin, ports: HostRunPorts): Promise<Known> {
  return askCapabilities(hostTransport(dir, pin, ports));
}

import type { Files } from '../core/files.ts';
import type { HostTokenFile } from '../open/host-tokens.ts';

/** The file of wake tokens over a run's files, which hold no modes. */
export function tokenFileOver(files: Files, path: string): HostTokenFile {
  return { read: () => files.read(path), writePrivate: (text) => files.write(path, text) };
}

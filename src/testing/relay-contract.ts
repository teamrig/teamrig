import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** One file of the relay contract: its path in the relay repository and under src/relay, and the SHA-256 of its bytes. */
export interface PinnedFile {
  readonly path: string;
  readonly sha256: string;
}

/**
 * The relay contract this client is built to: the relay repository's own files at `commit`, copied byte for byte into
 * src/relay/contract. The contract changes there first; a newer copy lands here with its commit and hashes in one change.
 */
export const RELAY_CONTRACT: { readonly repository: string; readonly commit: string; readonly files: readonly PinnedFile[] } = {
  repository: 'teamrig/relay',
  commit: 'bbb4263a984ff23890593a293dd336b2d9729a27',
  files: [
    { path: 'contract/protocol.md', sha256: '45ea439ad56e7ea9bc5b970333465e50b17f9ce34817087fe0eddfb926e86df5' },
    { path: 'contract/vectors/v1.json', sha256: 'a4803b70fb0a53216d5fea2f60cf97e3345dd0e52b5519da67888589fcb6ca5e' },
  ],
};

/** The bytes of one contract file of the copy in src/relay. */
export function readContractFile(path: string): Uint8Array {
  return readFileSync(new URL(`../relay/${path}`, import.meta.url));
}

/** The paths of `files` whose bytes, as `read` gives them, are not the pinned ones. */
export function changedContractFiles(files: readonly PinnedFile[], read: (path: string) => Uint8Array): readonly string[] {
  return files.filter((file) => createHash('sha256').update(read(file.path)).digest('hex') !== file.sha256).map((file) => file.path);
}

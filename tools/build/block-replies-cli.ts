import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadShippedHosts } from '../../src/composition/host-ports.ts';
import { KIT_LAUNCHER_FILE } from '../../src/restore/cli-launcher.ts';
import { fillLauncher, hostBlockReplies } from './block-replies.ts';
import { DIST_DIR } from './dist-dir.ts';

// Runs after tsc and before the integrity list, which hashes the launcher as it ships. The kit launcher imports no
// teamrig module, so that it can still answer when the version it starts is broken: each host's block reply goes into
// it here, from that host's own hook bridge.
const path = join(dirname(DIST_DIR), KIT_LAUNCHER_FILE);
const hosts = await loadShippedHosts((request) => Promise.reject(new Error(`the build runs no program: ${request.program}`)));
await writeFile(path, fillLauncher(await readFile(path, 'utf8'), hostBlockReplies(hosts)));

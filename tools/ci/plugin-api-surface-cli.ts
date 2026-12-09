import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { apiVersionOf, gateVerdict, parseSnapshot, snapshotText, verdictLines, type Snapshot } from './plugin-api-gate.ts';
import { readSurface } from './plugin-api-surface.ts';

const SNAPSHOT = 'tools/ci/plugin-api-surface.json';
const USAGE = 'usage: plugin-api-surface-cli.ts [--write] [--root <repo>]';

function readSnapshot(path: string): Snapshot | undefined {
  return existsSync(path) ? parseSnapshot(JSON.parse(readFileSync(path, 'utf8'))) : undefined;
}

/**
 * The plugin API gate (T6419) on this repo (or `--root <repo>`): reads the exported surface of src/plugin-api/index.ts
 * and fails when it differs from the snapshot, naming the major rise a breaking change needs or the `--write` that
 * records the rest. `--write` records the surface and its API_VERSION, and refuses while a change breaks an adapter
 * under the snapshot's major.
 */
async function main(args: readonly string[]): Promise<number> {
  const { root, rest } = takeRoot(args);
  const unknown = rest.filter((arg) => arg !== '--write');
  if (unknown.length > 0) throw new Error(`unknown option ${unknown.join(' ')} (${USAGE})`);
  const surface = readSurface(root);
  const version = apiVersionOf(surface);
  const path = join(root, SNAPSHOT);
  const snapshot = readSnapshot(path);
  const verdict = snapshot === undefined ? undefined : gateVerdict(snapshot, surface, version);
  if (rest.includes('--write')) {
    if (snapshot !== undefined && verdict?.kind === 'short') {
      for (const line of verdictLines(verdict, snapshot, version)) console.log(line);
      console.log('plugin API: wrote nothing: a change that breaks an adapter needs the major rise first');
      return EXIT_FINDINGS;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, snapshotText({ apiVersion: version, surface }));
    console.log(`plugin API: wrote ${SNAPSHOT} at ${version}`);
    return EXIT_CLEAN;
  }
  if (snapshot === undefined || verdict === undefined) {
    console.log(`plugin API: no snapshot at ${SNAPSHOT}; record it: node tools/ci/plugin-api-surface-cli.ts --write`);
    return EXIT_FINDINGS;
  }
  for (const line of verdictLines(verdict, snapshot, version)) console.log(line);
  if (verdict.kind !== 'same') return EXIT_FINDINGS;
  console.log(`plugin API: ${Object.keys(surface).length} entries at ${version} match ${SNAPSHOT}`);
  return EXIT_CLEAN;
}

process.exitCode = await runMain('plugin-api', () => main(process.argv.slice(2)), (line) => console.error(line));

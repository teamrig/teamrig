import { DIST_DIR } from '../build/dist-dir.ts';
import { runMain } from '../lib/run-main.ts';
import { builtFromUnder, formatDiagnostics, modDiagnostics } from './mod-typecheck.ts';

/** The mod's compiler options and files, at the repository root. */
const MOD_CONFIG = 'tsconfig.mod.json';

async function main(): Promise<number> {
  const root = process.cwd();
  const diagnostics = modDiagnostics(MOD_CONFIG, builtFromUnder(root, DIST_DIR));
  if (diagnostics.length > 0) {
    process.stderr.write(formatDiagnostics(diagnostics, root));
    return 1;
  }
  return 0;
}

process.exitCode = await runMain('mod-typecheck', main, (line) => console.error(line));

// Where `teamrig overlay install` finds npm (T6118): the npm that ships beside the Node.js running teamrig, started as
// `node <npm-cli.js>`, so the install needs no shell. A Windows `npm.cmd` starts only through cmd.exe, which would
// read the arguments as cmd syntax; PATH is searched only where no npm ships beside Node.js.
import { posix, win32 } from 'node:path';
import { findProgram, type ProgramSearch, type ProgramSearchDeps } from '../open/host-program.ts';

/** Where npm's own script sits beside the Node.js program `node`, by how each OS lays out a Node.js install. */
export function bundledNpmScripts(node: string, platform: NodeJS.Platform): readonly string[] {
  if (platform === 'win32') {
    return [win32.join(win32.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  }
  return [posix.join(posix.dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
}

/** npm as a program teamrig starts with no shell: the script beside `deps.node`, else npm found on PATH. */
export async function findNpm(deps: ProgramSearchDeps): Promise<ProgramSearch> {
  for (const script of bundledNpmScripts(deps.node, deps.platform)) {
    if (await deps.files.isPlainFile(script)) {
      return { kind: 'found', program: { command: deps.node, prefix: [script] } };
    }
  }
  return findProgram(deps, 'npm');
}

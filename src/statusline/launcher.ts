import { join } from 'node:path';
import { FIND_TEAMRIG_CLI, KIT_LAUNCHER_NAME } from '../core/launcher-script.ts';

/** The launcher's place under the kit home: `<kit home>/bin/statusline.mjs`. */
export function launcherPath(kitHome: string): string {
  return join(kitHome, 'bin', 'statusline.mjs');
}

/**
 * The launcher `teamrig statusline install` writes. Claude Code's settings name this file because it never
 * moves, while the version and plugin folders change with every version. On each run it finds teamrig's CLI
 * (FIND_TEAMRIG_CLI: the kit launcher, else Claude Code's plugin) and runs `teamrig statusline` (with `--pass` when
 * given) on the same input. Through the kit launcher it runs the lean entry in its own process (T7567): it imports
 * the kit launcher's `launch` and hands it a process whose exit only marks the call refused, so the launcher still
 * checks the install before the entry runs, and a refusal, or a launcher too old to export `launch`, goes on to the
 * child process runs below on the stdin nothing read yet. It always exits 0, so a missing version or a failed run
 * never breaks the status bar; with `--pass` it then passes the input on itself, so the status line after it still
 * runs. The text carries no kit version: it changes only when its own logic does, so an update leaves it alone.
 */
export const LAUNCHER_SCRIPT = String.raw`// Written by "teamrig statusline install"; "teamrig statusline uninstall" removes it.
// Runs "teamrig statusline" (the kit launcher, else Claude Code's plugin) on Claude Code's status input.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pass = process.argv.includes('--pass');
const tail = pass ? ['--pass'] : [];

${FIND_TEAMRIG_CLI}

const main = teamrigCli();

// The lean entry in this process (T7567): one node start per refresh, not two. The kit launcher runs nothing on
// import; its launch checks the install and imports the entry, which reads the stdin this script has not touched.
// Returns 'ran', 'refused' before the entry ran (stdin still unread), or 'failed' once it had started.
async function runInProcess(launcher) {
  let kit;
  try {
    kit = await import(pathToFileURL(launcher).href);
  } catch {
    return 'refused';
  }
  if (typeof kit.launch !== 'function' || typeof kit.textHash !== 'function' || typeof kit.nodeLauncherFiles !== 'object') return 'refused';
  let started = false;
  let refused = false;
  const head = process.argv.slice(0, 1);
  try {
    await kit.launch({
      argv: ['--launcher-entry', 'statusline', ...tail],
      kitHome: dirname(dirname(launcher)),
      launcherHash: kit.textHash(readFileSync(launcher, 'utf8')),
      files: kit.nodeLauncherFiles,
      run: async (entry, words) => {
        started = true;
        process.argv = [...head, entry, ...words];
        await import(pathToFileURL(entry).href);
      },
      // The child run below says the same refusal, so this one stays quiet.
      writeError: () => {},
      // Parts of a hook call's answer, which a status line never gives.
      blockReplies: new Map(),
      writeReply: () => {},
      hasReplied: () => false,
      onEnd: () => {},
      exit: () => {
        refused = true;
      },
    });
  } catch {
    refused = true;
  }
  return !refused ? 'ran' : started ? 'failed' : 'refused';
}

// The child runs, on the input read here: the lean entry first (T6808), through the kit launcher, which checks the
// install before it runs any entry, else the plugin's own. A nonzero exit is an older kit launcher with no such entry,
// so the full command runs; never a plugin instead, which nothing checked.
async function runInChild() {
  let input = '';
  try {
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) input += chunk;
  } catch {}
  const runNode = (words) => spawnSync(process.execPath, words, { input, encoding: 'utf8', windowsHide: true });
  let run;
  if (main !== undefined) {
    const entry = join(dirname(dirname(main)), 'statusline', 'entry-main.js');
    const lean = basename(main) === '${KIT_LAUNCHER_NAME}' ? [main, '--launcher-entry', 'statusline', ...tail] : existsSync(entry) ? [entry, ...tail] : undefined;
    run = lean === undefined ? undefined : runNode(lean);
    if (run === undefined || run.status !== 0) run = runNode([main, 'statusline', ...tail]);
  }
  if (run?.stderr) process.stderr.write(run.stderr);
  if (run !== undefined && run.status === 0) return process.stdout.write(run.stdout);
  failed(main === undefined ? 'teamrig not found' : 'teamrig failed', input);
}

function failed(problem, input) {
  process.stderr.write('teamrig statusline: ' + problem + '\n');
  process.stdout.write(pass ? input : problem + '\n');
}

// Never process.exit after a run here: on a pipe that may cut the entry's output short. An entry that failed in this
// process had read the input, so nothing runs again and only what it read is lost.
const inProcess = main !== undefined && basename(main) === '${KIT_LAUNCHER_NAME}' ? await runInProcess(main) : 'refused';
if (inProcess === 'refused') await runInChild();
else if (inProcess === 'failed') failed('teamrig failed', '');
`;

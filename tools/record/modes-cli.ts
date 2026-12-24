import { randomUUID } from 'node:crypto';
import { EXIT_CLEAN } from '../lib/exit.ts';
import { runMain } from '../lib/run-main.ts';
import { assembleModes, LAUNCH_MODES, MODE_EVENT, MODE_NOTES, modeCallOf, modeTurn } from './modes.ts';
import { inThrowawayFolder, recorderOptions, writeFiles } from './run.ts';

/**
 * Records the tool-call hook input Claude Code sends in each permission mode on this machine: one sealed session per
 * mode in a throwaway folder, each reading one file, then the inputs are scrubbed and written to `modes.json` under
 * `--out`, beside the recorded session, whose files stay as they are. Prints the word each mode's input reports.
 */
async function main(): Promise<number> {
  const opts = recorderOptions();
  inThrowawayFolder(opts, [MODE_EVENT], (run) => {
    writeFiles(run.cwd, { [MODE_NOTES]: 'one line of notes\n' });
    const sessions = LAUNCH_MODES.map((mode) => ({ mode, sessionId: randomUUID() }));
    for (const session of sessions) {
      run.play(modeTurn({ ...session, pluginDir: run.pluginDir, model: opts.model }));
    }
    const inputs = run.inputs();
    const files = assembleModes({ version: run.version, platform: process.platform, model: opts.model, sessions, inputs }, run.scrubber);
    writeFiles(opts.out, files);
    for (const session of sessions) {
      console.log(`record-modes: ${session.mode} reports ${modeCallOf(inputs, session).reported}`);
    }
    console.log(`record-modes: ${sessions.length} mode(s) of ${run.version.trim()} written to ${opts.out}`);
  });
  return EXIT_CLEAN;
}

process.exitCode = await runMain('record-modes', main, (line) => console.error(line));

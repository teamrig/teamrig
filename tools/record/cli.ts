import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { EXIT_CLEAN } from '../lib/exit.ts';
import { readTextIfPresent } from '../lib/files.ts';
import { runMain } from '../lib/run-main.ts';
import { eventsOf } from './plugin.ts';
import { assemble } from './recording.ts';
import { inThrowawayFolder, pathsOf, recorderOptions, writeFiles } from './run.ts';
import { turnsOf } from './turns.ts';

/** The hooks manifest whose events the recording must cover. */
const HOOKS_MANIFEST = resolve('plugins', 'teamrig', 'hooks', 'hooks.json');
/** The fixture folders a new recording replaces whole, so no file of an older one stays. */
const REPLACED = ['hooks', 'transcripts'];

/**
 * Records one Claude Code session on this machine and writes its fixture: a throwaway plugin records every hook
 * input of three sealed turns in an empty folder, then the inputs and the transcripts they name are scrubbed and
 * written under `--out`.
 */
async function main(): Promise<number> {
  const opts = recorderOptions();
  const events = eventsOf(JSON.parse(readFileSync(HOOKS_MANIFEST, 'utf8')));
  inThrowawayFolder(opts, events, (run) => {
    for (const turn of turnsOf({ sessionId: randomUUID(), pluginDir: run.pluginDir, model: opts.model, platform: process.platform })) {
      run.play(turn);
    }
    const inputs = run.inputs();
    const transcripts = pathsOf(inputs, 'transcript_path');
    const [session] = transcripts;
    if (session === undefined || transcripts.length > 1) {
      throw new Error(`the hook inputs name ${transcripts.length} session transcripts, not one`);
    }
    const files = assemble(
      {
        version: run.version,
        platform: process.platform,
        model: opts.model,
        events,
        inputs,
        session: { path: session, text: readFileSync(session, 'utf8') },
        helpers: pathsOf(inputs, 'agent_transcript_path').map((path) => ({ path, text: readTextIfPresent(path) })),
      },
      run.scrubber,
    );
    for (const folder of REPLACED) {
      rmSync(join(opts.out, folder), { recursive: true, force: true });
    }
    writeFiles(opts.out, files);
    console.log(`record: ${inputs.length} hook input(s) of ${run.version.trim()} written to ${opts.out}`);
  });
  return EXIT_CLEAN;
}

process.exitCode = await runMain('record', main, (line) => console.error(line));

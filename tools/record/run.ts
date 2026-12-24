import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { projectSlug } from '../../src/testing/folder-names.ts';
import { stringField, type JsonRecord } from '../lib/guards.ts';
import { recordedInputs, recorderPlugin } from './plugin.ts';
import { Scrubber } from './scrub.ts';
import { SEALED_ENV, type Turn } from './turns.ts';

/** Where the recorded fixtures live, from the repository's root. */
const DEFAULT_OUT = join('src', 'testing', 'recorded', 'claude-code');
/** The cheapest model that follows the tools turn's steps. */
const DEFAULT_MODEL = 'haiku';
/** Milliseconds one turn may take before it is killed. */
const TURN_TIMEOUT_MS = 600_000;

/** The options every recorder takes. */
export interface RecorderOptions {
  /** The fixture folder. */
  readonly out: string;
  readonly model: string;
  /** The program that runs Claude Code, and the arguments that go before each turn's own. */
  readonly claude: string;
  readonly claudeArgs: readonly string[];
  /** Leave the throwaway folder and the sessions' transcripts in place, to read what Claude Code really wrote. */
  readonly keep: boolean;
}

/** The options on the command line; one it does not know throws. */
export function recorderOptions(): RecorderOptions {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: DEFAULT_OUT },
      model: { type: 'string', default: DEFAULT_MODEL },
      claude: { type: 'string', default: 'claude' },
      'claude-arg': { type: 'string', multiple: true, default: [] },
      keep: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  return { out: resolve(values.out), model: values.model, claude: values.claude, claudeArgs: values['claude-arg'], keep: values.keep };
}

/** A recording under way in its throwaway folder. */
export interface RecordingRun {
  /** What `claude --version` printed. */
  readonly version: string;
  /** The folder of the plugin that records every hook input. */
  readonly pluginDir: string;
  /** The empty folder each turn runs in. */
  readonly cwd: string;
  /** Takes this machine's names out of what is recorded. */
  readonly scrubber: Scrubber;
  /** Runs one turn; one that fails is an error that names it. */
  play(turn: Turn): void;
  /** Every hook input recorded so far, in firing order. */
  inputs(): JsonRecord[];
}

/**
 * Hands `record` a run in a throwaway folder whose plugin records every input of `events`, then removes the folder and
 * the transcripts named by the inputs `record` read, or with `keep` leaves them and prints where the folder is.
 */
export function inThrowawayFolder(options: RecorderOptions, events: readonly string[], record: (run: RecordingRun) => void): void {
  // The native realpath spells out Windows' short 8.3 names, as Claude Code does in the paths it sends.
  const temp = realpathSync.native(tmpdir());
  const base = mkdtempSync(join(temp, 'teamrig-record-'));
  const pluginDir = join(base, 'plugin');
  const cwd = join(base, 'cwd');
  const outFile = join(base, 'out.jsonl');
  mkdirSync(cwd);
  writeFiles(pluginDir, recorderPlugin(events, outFile));
  let read: JsonRecord[] = [];
  try {
    record({
      version: claude(options, 'version', ['--version'], cwd),
      pluginDir,
      cwd,
      scrubber: new Scrubber({ cwd, temp, home: homedir(), user: userInfo().username, host: hostname() }),
      play: (turn) => {
        claude(options, `the ${turn.name} turn`, turn.args, cwd);
      },
      inputs: () => {
        read = recordedInputs(readFileSync(outFile, 'utf8'));
        return read;
      },
    });
  } finally {
    if (options.keep) {
      console.log(`record: kept ${base}`);
    } else {
      rmSync(base, { recursive: true, force: true });
      removeTranscripts(pathsOf(read, 'transcript_path'), cwd);
    }
  }
}

/** Runs Claude Code with `args` in `cwd`, its stdin closed, and returns what it printed; a run that fails is an error. */
function claude(options: RecorderOptions, name: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(options.claude, [...options.claudeArgs, ...args], {
    cwd,
    env: { ...process.env, ...SEALED_ENV },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: TURN_TIMEOUT_MS,
  });
  if (result.error !== undefined) {
    throw new Error(`${name}: ${options.claude} did not run: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${name}: ${options.claude} ended with exit ${result.status ?? 'none'}: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout;
}

/** Writes `files`, by their path in `dir`, with the folders they need. */
export function writeFiles(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    const file = join(dir, ...path.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** Each distinct value the inputs give under `key`, in order of first appearance. */
export function pathsOf(inputs: readonly JsonRecord[], key: string): string[] {
  return [...new Set(inputs.flatMap((input) => stringField(input, key) ?? []))];
}

/**
 * Removes the folders Claude Code kept `transcripts` in, each only when it is named after the throwaway session
 * folder `cwd`: nothing else is removed.
 */
function removeTranscripts(transcripts: readonly string[], cwd: string): void {
  for (const folder of new Set(transcripts.map((path) => dirname(path)))) {
    if (basename(folder) === projectSlug(cwd)) {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}

import { MODES_FILE } from '../../src/testing/recorded-modes.ts';
import { stringField, type JsonRecord } from '../lib/guards.ts';
import { assertScrubbed, pretty, versionNumber } from './recording.ts';
import type { Scrubber } from './scrub.ts';
import { sealedArgs, type Turn } from './turns.ts';

/** The words `claude --permission-mode` takes (2.1.358 `--help`), each recorded in a session of its own. */
export const LAUNCH_MODES = ['manual', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'] as const;

/** The event recorded: the one a guard answers before a tool call runs. */
export const MODE_EVENT = 'PreToolUse';

/** The file each turn reads, which the recorder writes into the session folder. */
export const MODE_NOTES = 'notes.txt';

export interface ModeTurnInput {
  readonly mode: string;
  readonly sessionId: string;
  readonly pluginDir: string;
  readonly model: string;
}

/**
 * The sealed turn that makes one tool call in `mode`. Read is the only built-in tool it has, so no mode, bypass
 * included, lets it change anything on the machine that records.
 */
export function modeTurn({ mode, sessionId, pluginDir, model }: ModeTurnInput): Turn {
  const prompt = `Read the file ${MODE_NOTES} in the current folder with the Read tool, then reply with the word done.`;
  return { name: mode, args: ['-p', prompt, '--session-id', sessionId, '--permission-mode', mode, '--tools', 'Read', ...sealedArgs(pluginDir, model)] };
}

/** The session one mode was launched in. */
export interface ModeSession {
  /** The word it was launched with. */
  readonly mode: string;
  readonly sessionId: string;
}

/** What a run of the modes recorder got from Claude Code, as it was on the machine. */
export interface RawModes {
  /** What `claude --version` printed. */
  readonly version: string;
  readonly platform: NodeJS.Platform;
  readonly model: string;
  /** The session each mode was launched in. */
  readonly sessions: readonly ModeSession[];
  readonly inputs: readonly JsonRecord[];
}

/** The first tool-call input of a mode's session, and the mode word it reports; throws when it sent none that names one. */
export function modeCallOf(inputs: readonly JsonRecord[], { mode, sessionId }: ModeSession): { readonly input: JsonRecord; readonly reported: string } {
  const input = inputs.find((one) => stringField(one, 'session_id') === sessionId && stringField(one, 'hook_event_name') === MODE_EVENT);
  const reported = input === undefined ? undefined : stringField(input, 'permission_mode');
  if (input === undefined || reported === undefined) {
    throw new Error(`the ${mode} session sent no ${MODE_EVENT} input that names a permission mode`);
  }
  return { input, reported };
}

/**
 * The modes fixture, by its path in the fixture folder, everything private scrubbed: the first tool-call input of each
 * mode's session, as Claude Code sent it, under the word the session was launched with. The word an input reports may
 * be another one, and is kept as it is for the specs to judge.
 *
 * Throws when a session sent no tool-call input, or one with no mode, and when the file still holds private data.
 */
export function assembleModes(raw: RawModes, scrubber: Scrubber): Readonly<Record<string, string>> {
  const inputs = raw.sessions.map((session): [string, unknown] => [session.mode, scrubber.value(modeCallOf(raw.inputs, session).input)]);
  const files = {
    [MODES_FILE]: pretty({
      host: 'claude-code',
      version: versionNumber(raw.version),
      platform: raw.platform,
      model: raw.model,
      inputs: Object.fromEntries(inputs),
    }),
  };
  assertScrubbed(files);
  return files;
}

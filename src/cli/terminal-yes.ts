import { runBy } from './agent-run.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The switch that makes a run that asks its person a yes only ask it: it previews, asks, writes nothing and says the
 * answer by its exit code, for a caller that goes on with the write itself (the npm bootstrap, src/install).
 */
export const ASK_SWITCH = 'ask';

type Asking = Pick<CliRuntime, 'interactive' | 'host' | 'shippedHosts' | 'env' | 'platform'>;

/**
 * Whether this run may ask its person a yes in their own terminal: only where it is one they type in and the run is
 * theirs. An agent's run, or one on a host that cannot tell it from the person's, never asks: a yes it read could be
 * the agent's own typing, so such a run takes `--yes` or previews.
 */
export function mayAskYes(runtime: Asking): boolean {
  return runtime.interactive && runBy(runtime).kind === 'person';
}

/** How many times {@link askWord} asks before it gives up on a word it does not know. */
export const WORD_TRIES = 3;

/**
 * Asks `question` for one of `words`, the first being the default an empty line takes; any case, spaces around it
 * ignored. A word not among them is asked again, up to WORD_TRIES in all; the input's end, or a last unknown word,
 * answers undefined, so the caller leaves the input for later and nothing is chosen for the person.
 */
export async function askWord<Word extends string>(
  runtime: Pick<CliRuntime, 'out' | 'readLine'>,
  question: string,
  words: readonly [Word, ...Word[]],
): Promise<Word | undefined> {
  const [fallback] = words;
  for (let tries = 0; tries < WORD_TRIES; tries++) {
    runtime.out.stdout(`${question} (${words.join('/')}) [${fallback}]`);
    const answer = await runtime.readLine();
    if (answer === undefined) {
      return undefined;
    }
    const typed = answer.trim().toLowerCase();
    if (typed === '') {
      return fallback;
    }
    const word = words.find((known) => known === typed);
    if (word !== undefined) {
      return word;
    }
    runtime.out.stdout(`"${typed}" is not one of ${words.join(', ')}`);
  }
  return undefined;
}

/**
 * Asks `question` and reads the person's answer: only `y` or `yes`, any case, spaces around it ignored, is a yes; an
 * empty line, any other word or the input's end is a no, so nothing changes without a typed yes.
 */
export async function askYes(runtime: Pick<CliRuntime, 'out' | 'readLine'>, question: string): Promise<boolean> {
  runtime.out.stdout(`${question} [y/N]`);
  const answer = await runtime.readLine();
  if (answer === undefined) {
    return false;
  }
  const word = answer.trim().toLowerCase();
  return word === 'y' || word === 'yes';
}

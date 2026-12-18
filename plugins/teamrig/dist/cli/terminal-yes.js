import { runBy } from "./agent-run.js";
/**
 * The switch that makes a run that asks its person a yes only ask it: it previews, asks, writes nothing and says the
 * answer by its exit code, for a caller that goes on with the write itself (the npm bootstrap, src/install).
 */
export const ASK_SWITCH = 'ask';
/**
 * Whether this run may ask its person a yes in their own terminal: only where it is one they type in and the run is
 * theirs. An agent's run, or one on a host that cannot tell it from the person's, never asks: a yes it read could be
 * the agent's own typing, so such a run takes `--yes` or previews.
 */
export function mayAskYes(runtime) {
    return runtime.interactive && runBy(runtime).kind === 'person';
}
/**
 * Asks `question` and reads the person's answer: only `y` or `yes`, any case, spaces around it ignored, is a yes; an
 * empty line, any other word or the input's end is a no, so nothing changes without a typed yes.
 */
export async function askYes(runtime, question) {
    runtime.out.stdout(`${question} [y/N]`);
    const answer = await runtime.readLine();
    if (answer === undefined) {
        return false;
    }
    const word = answer.trim().toLowerCase();
    return word === 'y' || word === 'yes';
}

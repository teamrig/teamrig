import { text } from 'node:stream/consumers';
import { errorMessage } from "../core/guards.js";
import { statusLineFromContext } from "./entry.js";
/** The entry's stdin, stdout and stderr: all of stdin read as text, and each output written as given. */
export function streamEntryIo(stdin, stdout, stderr) {
    return {
        readStdin: () => text(stdin),
        write: (line) => {
            stdout.write(line);
        },
        writeError: (line) => {
            stderr.write(line);
        },
    };
}
const SLOW = { kind: 'slow' };
/** The lean entry's answer, or `slow` when it throws: the full command then answers, and words any failure it meets. */
async function leanAnswer(io, input, pass) {
    try {
        return await statusLineFromContext(await io.deps(), input, pass);
    }
    catch {
        return SLOW;
    }
}
/**
 * Runs the status line for `argv`, the arguments after the entry script: the lean entry answers a bare run or
 * `--pass` from the session's kept context, and the full command answers everything else, any other argument
 * included, so its usage error stays the command's own. It never rejects: a failure is a line on stderr, as the
 * launcher reads a failed entry as one it lacks and would run the full command a second time.
 */
export async function runStatusLineEntry(argv, io) {
    try {
        await answerEntry(argv, io);
    }
    catch (error) {
        io.writeError(`teamrig statusline: ${errorMessage(error)}\n`);
    }
}
async function answerEntry(argv, io) {
    const input = await io.readStdin();
    const pass = argv.length === 1 && argv[0] === '--pass';
    const answer = argv.length === 0 || pass ? await leanAnswer(io, input, pass) : SLOW;
    if (answer.kind === 'slow') {
        await io.runFull(['statusline', ...argv], input);
        return;
    }
    io.write(`${answer.stdout}\n`);
    for (const line of answer.stderr) {
        io.writeError(`${line}\n`);
    }
}

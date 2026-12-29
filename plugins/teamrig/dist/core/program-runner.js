import { spawn } from 'node:child_process';
import { endOf } from "./shell-end.js";
/** A run stopped for printing more than its cap; nothing it printed is used. */
export class ProgramOutputCapError extends Error {
    name = 'ProgramOutputCapError';
    constructor(program, maxBytes) {
        super(`${program} printed more than ${maxBytes} bytes, so teamrig stopped it and used none of it`);
    }
}
/**
 * The real runner: `spawn` with no shell, stdin holding only the request's input, else closed at once, and the
 * caller's time limit. With `maxBytes`, a run that prints more than that, stdout and stderr together, is stopped and
 * rejects with ProgramOutputCapError: the cap of a tool whose output holds text people post, so no run's memory grows
 * without bound. Without it nothing is capped.
 *
 * The time limit bounds the whole run, not only the program: one that exits but leaves a child holding its stdout or
 * stderr open (a helper or a compiler it started) would keep `close` from coming until that child ends, so at the
 * limit the runner stops the program if it still runs and stops reading its pipes, and the run ends with what came,
 * marked as cut.
 */
export function nodeProgramRunner(timeoutMs, maxBytes = Number.POSITIVE_INFINITY, defaults = {}) {
    return (request) => new Promise((resolve, reject) => {
        const runEnv = request.env ?? defaults.env;
        const runCwd = request.cwd ?? defaults.cwd;
        const env = runEnv === undefined ? {} : { env: runEnv };
        const cwd = runCwd === undefined ? {} : { cwd: runCwd };
        const child = spawn(request.program, [...request.args], { ...env, ...cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        if (child.pid !== undefined) {
            defaults.started?.(child.pid);
        }
        let cut = false;
        const limit = setTimeout(() => {
            cut = true;
            child.kill();
            child.stdout.destroy();
            child.stderr.destroy();
        }, timeoutMs);
        // Cleared on a failed start too, so its timer never holds the process open (Node 22 keeps spawn's own).
        child.once('error', () => clearTimeout(limit));
        child.once('close', () => clearTimeout(limit));
        // A program may end without reading its input; the broken pipe that leaves is its end's business, not a crash.
        child.stdin.on('error', () => undefined);
        // Closed at once without input: the program reads end of file, as from a closed stdin.
        child.stdin.end(request.input ?? '');
        const stdout = [];
        const stderr = [];
        let printed = 0;
        let over = false;
        const keep = (into) => (chunk) => {
            if (over) {
                return;
            }
            printed += chunk.length;
            if (printed > maxBytes) {
                over = true;
                stdout.length = 0;
                stderr.length = 0;
                child.kill();
                return;
            }
            into.push(chunk);
        };
        child.stdout.on('data', keep(stdout));
        child.stderr.on('data', keep(stderr));
        child.once('error', reject);
        child.once('close', (code, signal) => {
            if (over) {
                reject(new ProgramOutputCapError(request.program, maxBytes));
                return;
            }
            // Joined before decoding, so a character split across two chunks reads whole.
            resolve({ end: endOf(code, signal), stdout: Buffer.concat(stdout).toString(request.stdoutAs ?? 'utf8'), stderr: Buffer.concat(stderr).toString('utf8'), ...(cut ? { cut } : {}) });
        });
    });
}

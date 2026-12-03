// The overlay port's pseudo-terminal over node-pty (T6118): ConPTY on Windows, forkpty on macOS and Linux. The package
// is loaded by src/overlay/packages.ts at run time, never imported here, so this file names only the few calls it
// makes and checks the module and each process it starts has them before using either.
import { constants } from 'node:os';
import { isRecord } from "../core/guards.js";
/** The terminal type the AI CLI is told it runs in when the session names none, as node-pty and xterm.js use. */
export const DEFAULT_TERM = 'xterm-256color';
function isFunction(value) {
    return typeof value === 'function';
}
function isNodePtyProcess(value) {
    return isRecord(value) && ['write', 'resize', 'kill', 'onData', 'onExit'].every((name) => isFunction(value[name]));
}
function isNodePtyExit(value) {
    return isRecord(value) && typeof value['exitCode'] === 'number' && (value['signal'] === undefined || typeof value['signal'] === 'number');
}
/** node-pty's module as loaded, else undefined: a CommonJS module loaded by import holds its exports under default. */
export function nodePtyModuleOf(loaded) {
    if (!isRecord(loaded))
        return undefined;
    const exports = isRecord(loaded['default']) ? loaded['default'] : loaded;
    const spawn = exports['spawn'];
    return isFunction(spawn) ? { spawn } : undefined;
}
/** A signal's name from its number, as Node names it, else the number. */
function signalName(signal) {
    const found = Object.entries(constants.signals).find(([, value]) => value === signal);
    return found?.[0] ?? `signal ${String(signal)}`;
}
/** How node-pty's exit reads as a ShellEnd. */
export function endOfExit(exit) {
    return exit.signal !== undefined && exit.signal !== 0 ? { kind: 'signal', signal: signalName(exit.signal) } : { kind: 'exited', code: exit.exitCode };
}
class NodePtyChild {
    ended;
    process;
    constructor(process) {
        this.process = process;
        this.ended = new Promise((resolve, reject) => {
            process.onExit((exit) => {
                if (isNodePtyExit(exit)) {
                    resolve(endOfExit(exit));
                }
                else {
                    reject(new Error('node-pty reported an exit of no known shape'));
                }
            });
        });
    }
    write(data) {
        this.process.write(data);
    }
    resize(size) {
        this.process.resize(size.cols, size.rows);
    }
    kill() {
        this.process.kill();
    }
    onData(listener) {
        this.process.onData(listener);
    }
}
/**
 * Starts programs in node-pty's pseudo-terminals, with the environment as given; the terminal type is the session's
 * own TERM, else DEFAULT_TERM. Throws as node-pty does when the program cannot start.
 */
export function nodePtyStarter(module) {
    return {
        start(request) {
            const options = { name: request.env['TERM'] ?? DEFAULT_TERM, cols: request.size.cols, rows: request.size.rows, cwd: request.cwd, env: request.env };
            const started = module.spawn(request.program, [...request.args], options);
            if (!isNodePtyProcess(started)) {
                throw new Error('node-pty started no process of the known shape');
            }
            return new NodePtyChild(started);
        },
    };
}

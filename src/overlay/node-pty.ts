// The overlay port's pseudo-terminal over node-pty (T6118): ConPTY on Windows, forkpty on macOS and Linux. The package
// is loaded by src/overlay/packages.ts at run time, never imported here, so this file names only the few calls it
// makes and checks the module and each process it starts has them before using either.
import { constants } from 'node:os';
import type { ShellEnd } from '../core/shell-end.ts';
import { isRecord } from '../core/guards.ts';
import type { PtyChild, PtySize, PtyStart, PtyStarter } from './pty.ts';

/** The terminal type the AI CLI is told it runs in when the session names none, as node-pty and xterm.js use. */
export const DEFAULT_TERM = 'xterm-256color';

/** How node-pty says a process ended: a signal number where one stopped it (0 or none on Windows). */
interface NodePtyExit {
  readonly exitCode: number;
  readonly signal?: number | undefined;
}

/** The calls of node-pty's process this adapter makes. */
interface NodePtyProcess {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): unknown;
  /** The exit is read as unknown: its shape is checked before use. */
  onExit(listener: (exit: unknown) => void): unknown;
}

/** node-pty's `spawn`, a function the module check found. */
export interface NodePtyModule {
  readonly spawn: (...args: readonly unknown[]) => unknown;
}

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === 'function';
}

function isNodePtyProcess(value: unknown): value is NodePtyProcess {
  return isRecord(value) && ['write', 'resize', 'kill', 'onData', 'onExit'].every((name) => isFunction(value[name]));
}

function isNodePtyExit(value: unknown): value is NodePtyExit {
  return isRecord(value) && typeof value['exitCode'] === 'number' && (value['signal'] === undefined || typeof value['signal'] === 'number');
}

/** node-pty's module as loaded, else undefined: a CommonJS module loaded by import holds its exports under default. */
export function nodePtyModuleOf(loaded: unknown): NodePtyModule | undefined {
  if (!isRecord(loaded)) return undefined;
  const exports = isRecord(loaded['default']) ? loaded['default'] : loaded;
  const spawn = exports['spawn'];
  return isFunction(spawn) ? { spawn } : undefined;
}

/** A signal's name from its number, as Node names it, else the number. */
function signalName(signal: number): string {
  const found = Object.entries(constants.signals).find(([, value]) => value === signal);
  return found?.[0] ?? `signal ${String(signal)}`;
}

/** How node-pty's exit reads as a ShellEnd. */
export function endOfExit(exit: NodePtyExit): ShellEnd {
  return exit.signal !== undefined && exit.signal !== 0 ? { kind: 'signal', signal: signalName(exit.signal) } : { kind: 'exited', code: exit.exitCode };
}

class NodePtyChild implements PtyChild {
  readonly ended: Promise<ShellEnd>;
  private readonly process: NodePtyProcess;

  constructor(process: NodePtyProcess) {
    this.process = process;
    this.ended = new Promise((resolve, reject) => {
      process.onExit((exit) => {
        if (isNodePtyExit(exit)) {
          resolve(endOfExit(exit));
        } else {
          reject(new Error('node-pty reported an exit of no known shape'));
        }
      });
    });
  }

  write(data: string): void {
    this.process.write(data);
  }

  resize(size: PtySize): void {
    this.process.resize(size.cols, size.rows);
  }

  kill(): void {
    this.process.kill();
  }

  onData(listener: (data: string) => void): void {
    this.process.onData(listener);
  }
}

/**
 * Starts programs in node-pty's pseudo-terminals, with the environment as given; the terminal type is the session's
 * own TERM, else DEFAULT_TERM. Throws as node-pty does when the program cannot start.
 */
export function nodePtyStarter(module: NodePtyModule): PtyStarter {
  return {
    start(request: PtyStart): PtyChild {
      const options = { name: request.env['TERM'] ?? DEFAULT_TERM, cols: request.size.cols, rows: request.size.rows, cwd: request.cwd, env: request.env };
      const started = module.spawn(request.program, [...request.args], options);
      if (!isNodePtyProcess(started)) {
        throw new Error('node-pty started no process of the known shape');
      }
      return new NodePtyChild(started);
    },
  };
}

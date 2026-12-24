import { DEFAULT_HOST } from '../composition/adapters.ts';
import type { ShippedHosts } from '../composition/host-ports.ts';
import type { ProgramRequest, ProgramResult, ProgramRunner } from '../core/program-runner.ts';
import { isUnsupported, type HostPorts, type WakeDelivery } from '../ports/host/index.ts';
import { SHIPPED_HOST, shippedHost } from './host.ts';
import { shippedTranscripts } from './shipped-transcripts.ts';

/** The host id a spec runs a session in to wake it through its program, as Codex CLI is (src/cli/host-wake.ts). */
export const WAKING_HOST = 'codex-cli';

/** The program the waking host's sessions are woken through, found on PATH `/bin`. */
export const WAKING_PROGRAM = '/bin/codex';

const OK: ProgramResult = { end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' };

/** A transcript line `STOPPING_PORTS` reads as a turn that ended at `at` on `error`, as the host's reader names it. */
export function stoppedTurnLine(at: number, error: string): string {
  return `stopped ${at} ${error}\n`;
}

/** A transcript line `STOPPING_PORTS` reads as the plan's windows taken at `at`: the five-hour one full, resetting at `resetsAt`. */
export function fullWindowLine(at: number, resetsAt: number): string {
  return `windows ${at} ${resetsAt}\n`;
}

const STOPPED = /^stopped (\d+) (\S+)$/;
const WINDOWS = /^windows (\d+) (\d+)$/m;

/**
 * The ports of a host that runs no hook when a turn stops on the usage limit, as Codex CLI: only its transcript tells
 * the stop (`stoppedTurnLine`) and the plan's windows (`fullWindowLine`). Any other line is the shipped reader's.
 */
export const STOPPING_PORTS: (ports: HostPorts) => Pick<HostPorts, 'transcripts' | 'usage'> = ({ usage }) => {
  const shipped = shippedTranscripts();
  return {
    transcripts: {
      ...shipped,
      entry(line, only) {
        const [, at, error] = STOPPED.exec(line) ?? [];
        if (at === undefined || error === undefined) {
          return shipped.entry(line, only);
        }
        return { kind: 'turn-end', at: Number(at), error, id: undefined, parent: undefined, session: undefined, thread: undefined, meta: false, job: undefined };
      },
    },
    usage: isUnsupported(usage)
      ? usage
      : {
          ...usage,
          transcriptWeekReading(tail) {
            const [, at, resetsAt] = WINDOWS.exec(tail) ?? [];
            return at === undefined ? undefined : { at: Number(at), limits: { fiveHour: { usedPct: 100, resetsAt: Number(resetsAt) }, sevenDay: null } };
          },
        },
  };
};

/**
 * The default host beside WAKING_HOST, whose launcher wakes a session by `codex wake <session> <text>` and reads
 * `delivery` from each run; `over` replaces ports of WAKING_HOST.
 */
export function wakingHosts(delivery: WakeDelivery = { kind: 'delivered' }, over: (ports: HostPorts) => Partial<HostPorts> = () => ({})): ShippedHosts {
  const waking = shippedHost((given) => {
    const ports = SHIPPED_HOST(given);
    const { launcher } = ports;
    if (isUnsupported(launcher)) {
      throw new Error('the shipped host tells nothing of its sessions');
    }
    return { ...ports, ...over(ports), launcher: { ...launcher, program: 'codex', wake: { args: (session, text) => ['wake', session, text], outcome: () => delivery } } };
  });
  return { [DEFAULT_HOST]: shippedHost(SHIPPED_HOST), [WAKING_HOST]: waking };
}

/** A program runner that keeps each request in `runs` and answers it with a clean exit. */
export function recordingRunner(runs: ProgramRequest[]): ProgramRunner {
  return async (request) => {
    runs.push(request);
    return OK;
  };
}

/** A program runner that throws `message` at each request, as one whose program could not start does. */
export function failingRunner(message: string): ProgramRunner {
  return async () => {
    throw new Error(message);
  };
}

import type { ShippedHosts } from '../../src/composition/host-ports.ts';
import type { ProgramRunner } from '../../src/core/program-runner.ts';
import { BLOCK_REASON_MARK } from '../../src/kit/launcher.ts';
import { portIfSupported } from '../../src/ports/host/index.ts';
import { isRecord } from '../lib/guards.ts';

/** Host id, then the host's own event name, to the reply that blocks there, the mark where the reason goes. */
export type HostBlockReplies = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The line tsc compiles from src/kit/launcher.ts, which the build fills. */
export const EMPTY_REPLIES_LINE = "const BLOCK_REPLIES_JSON = '{}';";

/** The build only reads what each host declares, so an adapter that would start a program here fails the build. */
export const refuseProgram: ProgramRunner = ({ program }) => Promise.reject(new Error(`the build runs no program: ${program}`));

/** Whether `reply` is one JSON object with the mark inside it: what a host can read as a refusal with its reason. */
function holdsReason(reply: string): boolean {
  if (!reply.includes(BLOCK_REASON_MARK)) return false;
  try {
    return isRecord(JSON.parse(reply));
  } catch {
    return false;
  }
}

/**
 * The block reply of each event a shipped host's hook bridge declares (`blocksByReply`), in the bridge's own words. A
 * host that declares none is left out: exit 2 is its block. A reply that would not carry the reason throws, as the
 * launcher would otherwise answer a call it must refuse with a text the host does not take for a refusal.
 */
export function hostBlockReplies(hosts: ShippedHosts): HostBlockReplies {
  const found: Record<string, Readonly<Record<string, string>>> = {};
  for (const [id, { ports }] of Object.entries(hosts)) {
    const bridge = portIfSupported(ports({ env: {}, platform: process.platform }).hooks);
    const declared = Object.entries(bridge?.blocksByReply ?? {});
    if (bridge === undefined || declared.length === 0) continue;
    found[id] = Object.fromEntries(
      declared.map(([event, on]) => {
        const reply = bridge.reply(on, { verdict: { kind: 'block', reason: BLOCK_REASON_MARK } });
        if (!holdsReason(reply)) throw new Error(`${id}: its reply to a blocked ${event} is no JSON object holding the reason`);
        return [event, reply];
      }),
    );
  }
  return found;
}

/** The compiled launcher `script` with `replies` in place of its empty table; one without that line, or with two, throws. */
export function fillLauncher(script: string, replies: HostBlockReplies): string {
  const parts = script.split(EMPTY_REPLIES_LINE);
  if (parts.length !== 2) throw new Error(`the compiled launcher holds its empty block reply table ${parts.length - 1} times, not once`);
  return parts.join(`const BLOCK_REPLIES_JSON = ${JSON.stringify(JSON.stringify(replies))};`);
}

import { sessionTranscriptsIfKnown } from '../host.ts';
import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { KIT_NAME } from '../../core/home.ts';
import { decideColdSend, JsonlColdSendLog, type ColdSendFacts, type SentMessage } from '../../hooks/cold-send.ts';
import { refusal } from '../../hooks/permission.ts';
import { RECEIVER_TABS, tabsOf } from '../../inbox/marks.ts';
import type { HookReply } from '../../ports/host/index.ts';
import type { Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { inboxDepsOf } from '../inbox-deps.ts';

/**
 * The cold-send hold for a message a call sends, as the hook's reply; undefined lets the message go: a
 * receiver that is not a team session (a helper, a pipe), the sender's own session, a receiver with
 * no transcript yet, or one active within `messages.coldAfterMinutes`. Idle time runs from the
 * receiver's last write to its own transcript, never its subagents': their work does not keep the
 * receiver's context cached.
 */
export async function coldSendHold(runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, message: SentMessage, hostSession: string): Promise<HookReply | undefined> {
  const { coldAfterMinutes } = config.messages;
  if (coldAfterMinutes === 0) {
    return undefined;
  }
  const receiver = roster.lookup(message.to);
  if (!receiver.ok) {
    return undefined;
  }
  const { marks } = await inboxDepsOf(runtime, kit.paths).marks.read();
  const tabs = tabsOf(marks, receiver.id, RECEIVER_TABS);
  if (tabs.includes(hostSession)) {
    return undefined;
  }
  const last = await sessionTranscriptsIfKnown(runtime)?.lastWriteOf(tabs);
  if (last === undefined) {
    return undefined;
  }
  const now = runtime.clock.now();
  const facts: ColdSendFacts = {
    hostSession,
    to: receiver.id,
    name: roster.nameOf(receiver.id) ?? receiver.id,
    idleMs: now - last,
    coldAfterMinutes,
    now: new Date(now),
    command: KIT_NAME,
    wakeNow: config.wake.enabled,
  };
  const verdict = await decideColdSend(new JsonlColdSendLog(runtime.files, kit.paths.coldSends), facts, runtime.mayActOnce);
  return verdict.kind === 'hold' ? refusal(verdict.reason) : undefined;
}

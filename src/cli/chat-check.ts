import { NOTICE_KINDS } from '../chat/kind.ts';
import { OWNER_GATED_KEYS } from '../config/owner-gated.ts';
import type { ChatConfig } from '../config/types.ts';
import type { UnownedWarning } from './unowned.ts';

/**
 * CHAT-UNROUTED, CHAT-UNKNOWN and CHAT-UNGATED (#2473 slice 1), for `check`: a kind `chat.notices` maps to no chat
 * connector sends nothing; an id it names that is no configured chat connector is a typo or a connector removed; and
 * the kind map and the connector sections must stay owner-gated (C1), else a session could send the team's data out.
 * The chat config is the owner's, so each warning goes to the lead, who takes it to the owner. Each key names the team
 * and what stands, so the lead is told once while it does.
 */
export function chatConfigWarnings(team: string, chat: Pick<ChatConfig, 'notices'>, connectors: Readonly<Record<string, unknown>>, chatIds: readonly string[], gated: readonly (readonly string[])[] = OWNER_GATED_KEYS): UnownedWarning[] {
  const source = `the chat check of team ${team} (chat.notices, connectors)`;
  const warnings: UnownedWarning[] = [];
  for (const kind of NOTICE_KINDS) {
    const ids = chat.notices[kind];
    if (ids === undefined) {
      continue;
    }
    for (const id of ids.filter((each) => !chatIds.includes(each))) {
      const why = Object.hasOwn(connectors, id) ? 'whose adapter is no chat connector' : 'that is not configured under connectors';
      warnings.push({ key: `chat-unknown ${team} ${kind} ${id}`, source, text: `CHAT-UNKNOWN team ${team}: chat.notices.${kind} names ${id}, ${why}; the owner fixes the id or adds the connector` });
    }
    if (!ids.some((id) => chatIds.includes(id))) {
      warnings.push({ key: `chat-unrouted ${team} ${kind}`, source, text: `CHAT-UNROUTED team ${team}: chat.notices.${kind} names no configured chat connector, so no ${kind} notice reaches the chat; the owner maps it or removes the kind` });
    }
  }
  for (const key of [['chat'], ['connectors']]) {
    if (!gated.some((path) => path.length <= key.length && path.every((part, index) => key[index] === part))) {
      warnings.push({ key: `chat-ungated ${team} ${key.join('.')}`, source, text: `CHAT-UNGATED team ${team}: ${key.join('.')} is not owner-gated, so a session could send notices to a chat of its choosing; restore it in OWNER_GATED_KEYS` });
    }
  }
  return warnings;
}

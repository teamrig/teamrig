import { HOOK_ANSWER_LIMIT, nodeHookClientPorts, nodeHookSend } from '../serve/hook-client-node.ts';
import type { RunnerClientPorts } from './channel-client.ts';
import { ORDER_ANSWER_MAC_HEADER } from './channel-signing.ts';

/** The ports askRunner gives its orders through, on the real filesystem and the loopback network. */
export function nodeRunnerClientPorts(): RunnerClientPorts {
  const { readText, mint } = nodeHookClientPorts();
  return { readText, mint, send: (sent) => nodeHookSend(sent, HOOK_ANSWER_LIMIT, ORDER_ANSWER_MAC_HEADER) };
}

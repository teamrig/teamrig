/**
 * Rollout lines for the Codex CLI adapter's specs, built from the source, not recorded from a run.
 *
 * Each one is written by hand from codex-rs's `RolloutLine` (`{timestamp, type, payload}`, `type` one of
 * `session_meta`, `response_item`, `compacted`, `turn_context`, `event_msg`) and the `ResponseItem` and `EventMsg`
 * shapes it serializes. No Codex produced them: the ids and texts are made up, so each pins one case on its own. What
 * a running Codex writes is pinned by `rollout-sample.jsonl` beside this file, recorded on Codex CLI 0.171.0-alpha.13.2
 * against a scripted model server (its paths and long texts redacted; line order, types and field names exact).
 */

export const AT = '2030-01-08T09:00:00.000Z';

type Json = Readonly<Record<string, unknown>>;

function rolloutLine(type: string, payload: Json): string {
  return JSON.stringify({ timestamp: AT, type, payload });
}

/** A message item given to or written by the model, its parts as Codex types them by role. */
export function messageLine(role: 'user' | 'developer' | 'assistant', texts: readonly string[], id?: string): string {
  const part = role === 'assistant' ? 'output_text' : 'input_text';
  return rolloutLine('response_item', { type: 'message', ...(id === undefined ? {} : { id }), role, content: texts.map((text) => ({ type: part, text })) });
}

/** A function call the model made, its arguments a JSON text as Codex keeps them. */
export function functionCallLine(callId: string, name: string, args: Json, id?: string): string {
  return rolloutLine('response_item', { type: 'function_call', ...(id === undefined ? {} : { id }), name, arguments: JSON.stringify(args), call_id: callId });
}

/** A freeform tool call (`apply_patch` on newer models), its input the raw text. */
export function customCallLine(callId: string, name: string, input: string): string {
  return rolloutLine('response_item', { type: 'custom_tool_call', status: 'completed', call_id: callId, name, input });
}

/** A shell call's output as Codex's shell tool writes it: a JSON text of the output and its exit code. */
export function shellOutputLine(callId: string, output: string, exitCode: number): string {
  return rolloutLine('response_item', { type: 'function_call_output', call_id: callId, output: JSON.stringify({ output, metadata: { exit_code: exitCode, duration_seconds: 0.2 } }) });
}

/** A function call's output as a plain text, or as Codex's object form with its `success` mark. */
export function plainOutputLine(callId: string, output: string | Json): string {
  return rolloutLine('response_item', { type: 'function_call_output', call_id: callId, output });
}

/** A freeform tool call's output, a plain text. */
export function customOutputLine(callId: string, output: string): string {
  return rolloutLine('response_item', { type: 'custom_tool_call_output', call_id: callId, output });
}

/** A reasoning item: its summary only, the rest encrypted. */
export function reasoningLine(): string {
  return rolloutLine('response_item', { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Weighing the page.' }], encrypted_content: 'gAAAA' });
}

/** The line Codex writes where it compacted the session, with the summary that replaces the history. */
export function compactedLine(message: string): string {
  return rolloutLine('compacted', { message });
}

/** An event of Codex's event stream. */
export function eventLine(type: string, fields: Json = {}): string {
  return rolloutLine('event_msg', { type, ...fields });
}

/** The end of a turn that failed with `error`, as `TurnCompleteEvent` keeps it: the message and the `CodexErrorInfo`. */
export function failedTurnLine(error: string | Json): string {
  return eventLine('task_complete', { turn_id: 'turn_1', last_agent_message: null, error: { message: 'The turn failed.', codex_error_info: error } });
}

/** A `token_count` event for one model call: its use and the session's total. */
export function tokenCountLine(input: number, cached: number, output: number): string {
  const usage = { input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output };
  return eventLine('token_count', { info: { total_token_usage: usage, last_token_usage: usage, model_context_window: 272_000 }, rate_limits: null });
}

/** The session's first line: its id, the folder it ran in and the Codex that wrote it. */
export function sessionMetaLine(id: string, cwd = '/work/project'): string {
  return rolloutLine('session_meta', { id, timestamp: AT, cwd, originator: 'codex_cli_rs', cli_version: '0.170.0', source: 'cli' });
}

/** The context a turn starts with: its model, effort and restriction. */
export function turnContextLine(model: string): string {
  return rolloutLine('turn_context', { cwd: '/work/project', approval_policy: 'on-request', sandbox_policy: { type: 'workspace-write' }, model, effort: 'medium', summary: 'auto' });
}

import type { ShellCall, ToolCall } from '../ports/host/index.ts';

/** A shell call that carries a command line. */
export type CommandedShell = ShellCall & { readonly command: string };

/**
 * Whether a hook may allow the call in the person's place: a shell call with a command line whose output the hooks
 * see. A line whose output no hook sees (`outputUnseen`) is never one, as an allow rests on the output being masked
 * after the run; its guards still judge it, and the host's own permission check decides (T7670).
 */
export function allowableShell(call: ToolCall | undefined): call is CommandedShell {
  return call?.kind === 'shell' && call.command !== undefined && call.outputUnseen !== true;
}

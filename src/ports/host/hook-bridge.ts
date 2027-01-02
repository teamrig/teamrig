import type { JsonRecord } from '../../core/guards.ts';
import type { ObservedPermission } from './permission-mode.ts';
import type { ToolAnswer, ToolCall } from './tool-call.ts';

/**
 * The moments of a session a host may call teamrig at, under teamrig's own names. A host maps each of its hook
 * events to one of them, and one it has no name for reaches the core as `other`.
 */
export const HOOK_EVENTS = [
  'session-start',
  'session-end',
  'prompt',
  'tool-start',
  'permission-prompt',
  'tool-end',
  'tool-failed',
  'stop',
  'stop-failed',
  'helper-start',
  'helper-stop',
  'compact-start',
  'compact-end',
  'form-start',
  'form-end',
] as const;

export type HookEventName = (typeof HOOK_EVENTS)[number];

export function isHookEventName(value: unknown): value is HookEventName {
  return HOOK_EVENTS.some((name) => name === value);
}

/**
 * Why a session started, under teamrig's own names, so no host's word reaches the core: `new` a fresh session,
 * `resumed` one reopened from its transcript, `cleared` one whose context the human wiped, `compacted` one the host
 * restarted on a summary of its context, `forked` a new session branched from another's transcript.
 */
export const START_KINDS = ['new', 'resumed', 'cleared', 'compacted', 'forked'] as const;

export type StartKind = (typeof START_KINDS)[number];

/** The helper agent a hook event came from. */
export interface HookHelper {
  readonly id: string | undefined;
  readonly type: string | undefined;
  readonly transcript: string | undefined;
}

/**
 * One hook call as the core reads it. Every field is always there, undefined when the host sent none, and the
 * host's own payload is not: a reader that needs more asks the port for a field, so no host's key names reach the
 * core.
 */
export interface HookEvent {
  readonly name: HookEventName | 'other';
  /** The event as the host names it: for the logs and for `other`. */
  readonly hostName: string | undefined;
  /** The host's session id, undefined when it is absent or not shaped as one. */
  readonly session: string | undefined;
  readonly cwd: string | undefined;
  /** The path of the session's transcript. */
  readonly transcript: string | undefined;
  /** The title the human gave the session in the host's own lists; undefined when the host sent none or a blank one. */
  readonly title: string | undefined;
  /** Set when a helper agent, not the session itself, made the call. */
  readonly helper: HookHelper | undefined;
  /** The tool call the event is about. */
  readonly call: ToolCall | undefined;
  /** What the human typed, on `prompt`, or what the host itself submitted there (see `hostPrompt`). */
  readonly prompt: string | undefined;
  /**
   * Whether the host itself submitted the prompt, no one typing it: a background task's notice, another session's
   * message. Such a prompt must not mark the session the one the person last typed in (T5388).
   */
  readonly hostPrompt: boolean;
  /** The model's last reply, on a stop. */
  readonly lastReply: string | undefined;
  /** Whether this stop follows one a hook already blocked: a second block could loop for ever. */
  readonly stopActive: boolean;
  /** Why the session started, on `session-start`; undefined when the host told none or a word teamrig does not know. */
  readonly start: StartKind | undefined;
  /** Why the session ended, in the host's word, on `session-end`. */
  readonly reason: string | undefined;
  /** What started a compaction, in the host's word. */
  readonly trigger: string | undefined;
  readonly model: string | undefined;
  /** How hard the model is set to think, in the host's word. */
  readonly effort: string | undefined;
  /** The permission mode the session runs in, as the host reported it on this call; undefined when it told none. */
  readonly permission: ObservedPermission | undefined;
  /** The text of a form or a notice the event shows the human. */
  readonly message: string | undefined;
  /** What failed, on `stop-failed` and `tool-failed`. */
  readonly error: string | undefined;
}

/** What a hook rules on the moment it was called at. */
export type HookVerdict =
  | { readonly kind: 'allow'; readonly reason?: string | undefined }
  | {
      readonly kind: 'deny';
      readonly reason: string;
      /** What in the call the guard refused it for (paths or words as read); for refusal triage, never shown to the model. */
      readonly reached?: readonly string[] | undefined;
    }
  /** `hidePrompt` asks the host to keep a refused prompt out of the transcript. */
  | {
      readonly kind: 'block';
      readonly reason: string;
      readonly hidePrompt?: boolean | undefined;
      /** What in the call the guard refused it for (paths or words as read); for refusal triage, never shown to the model. */
      readonly reached?: readonly string[] | undefined;
    }
  /**
   * Run the tool call with `input` in place of the model's (T6012): the whole tool input, the host's own shape. Only a
   * bridge that declares {@link HookBridge.inputRewrite} is given one, and only before a tool call.
   */
  | { readonly kind: 'rewrite'; readonly input: JsonRecord; readonly reason?: string | undefined };

/** A verdict that stops what the hook was called on: a deny or a block. */
export type HookRefusal = Extract<HookVerdict, { readonly kind: 'deny' | 'block' }>;

/** The refusal in a verdict; undefined for an allow, a rewrite and no verdict. */
export function refusalOf(verdict: HookVerdict | undefined): HookRefusal | undefined {
  return verdict?.kind === 'deny' || verdict?.kind === 'block' ? verdict : undefined;
}

/**
 * What a hook answers, in the core's terms: each part is optional, and a host drops the parts it has no place
 * for on the event at hand.
 */
export interface HookReply {
  readonly verdict?: HookVerdict | undefined;
  /** Text for the model. */
  readonly context?: string | undefined;
  /** Text for the human. */
  readonly notice?: string | undefined;
  /** The terminal tab's title. */
  readonly tabTitle?: string | undefined;
  /** The session's title in the host's own lists. */
  readonly sessionTitle?: string | undefined;
  /** What the model sees in place of the tool's own answer. */
  readonly toolOutput?: ToolAnswer | undefined;
}

/**
 * The switch in a session's environment that makes a host stop writing the terminal tab's title of its own, so the
 * title a hook writes (`HookReply.tabTitle`) stays.
 */
export interface TitleSwitch {
  /** The environment variable the host reads. */
  readonly variable: string;
  /** A value that turns it on: the one a note tells the person to set. */
  readonly value: string;
  /** Whether `env` has the switch on, read the way the host reads it. */
  on(env: Readonly<Record<string, string | undefined>>): boolean;
  /**
   * The key of the host's user settings (its paths port's `userSettings`) whose object sets each session's
   * environment, where `teamrig install` turns the switch on. Added in plugin API 2.x as optional: left out, the host
   * keeps no such object, and the person sets the variable themselves.
   */
  readonly settingsEnv?: string | undefined;
}

/** The port that turns a host's hook call into a {@link HookEvent} and a {@link HookReply} into what the host reads. */
export interface HookBridge {
  /**
   * The event a hook's input holds; undefined when it is not the host's hook input at all. `hostEvent` is the event
   * the hook's command line named (`--host-event`), for a host whose input does not name it; a host whose input does
   * reads its own.
   */
  parse(raw: string, hostEvent?: string): HookEvent | undefined;
  /**
   * Why a hook input does not read as the event `hostEvent` its command line named; undefined when it reads. A guard
   * hook refuses such a call rather than pass one it cannot judge. Optional (plugin API 0.8.0): a host whose input
   * names its own event takes no `--host-event` and leaves it out.
   */
  unreadable?(raw: string, hostEvent: string): string | undefined;
  /** The text to write on standard output for `reply` to the event `on`; empty when there is nothing to write. */
  reply(on: HookEventName, reply: HookReply): string;
  /** The switch that leaves the tab's title to hooks; undefined when the host writes no title of its own, so hooks always have it. */
  readonly titleSwitch: TitleSwitch | undefined;
  /**
   * Whether the host runs a tool call with the input a hook's reply gives before it, so a `rewrite` verdict reaches
   * the model as the call it runs (T6012). Optional (plugin API 0.12.0): left out, the host is never given a rewrite.
   */
  readonly inputRewrite?: boolean | undefined;
  /**
   * What process starts a hook: `session`, the host's own session process, as Claude Code starts its hooks (exec
   * form, no shell); `shell`, a shell the host starts for the hook's line (`cmd /C`, `$SHELL -lc`), which ends with
   * the hook. teamrig records the session's process from it: the hook's parent for `session`, else the host program
   * above that shell. Optional: left out, a hook may run under a shell.
   */
  readonly hookParent?: HookParent | undefined;
  /**
   * Where a tool-end or tool-failed reply's `context` and `notice` go: `reply`, the host reads them in that reply;
   * `next-prompt`, the host's reply after a tool has no field for them, so teamrig keeps them and gives them with the
   * session's next prompt reply (T5583). Optional: left out, `reply`.
   */
  readonly toolEndText?: 'reply' | 'next-prompt' | undefined;
  /**
   * The host's own event names, each with teamrig's name for it, whose block teamrig always gives as this bridge's
   * printed reply, exit 0, also where only the kit launcher is left to answer. The build writes those replies into the
   * launcher. Optional: left out, or for an event not named, a block with no reply of its own is exit 2.
   */
  readonly blocksByReply?: Readonly<Record<string, HookEventName>> | undefined;
  /**
   * The answer that stands in for `call`'s own when the secret redactor could not check it (T7943): `notice` in a shape
   * the host takes for that tool, built from constants, with nothing copied from the withheld answer. Optional: left
   * out, the notice goes in the plain form of the answer's own kind.
   */
  withheldAnswer?(call: ToolCall, notice: string): ToolAnswer;
}

/** What process starts a hook (`HookBridge.hookParent`). */
export type HookParent = 'session' | 'shell';

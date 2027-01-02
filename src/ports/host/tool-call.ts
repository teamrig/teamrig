import type { JsonRecord } from '../../core/guards.ts';

/**
 * What a tool call is for, whatever the host names the tool: the core's guards and reminders ask for a kind and its
 * fields, never for a tool's name or the keys of its input. `task-input` is a host's own task list; `other` is every
 * tool the core has no rule for.
 */
export const TOOL_KINDS = ['shell', 'read', 'edit', 'search', 'web', 'helper', 'skill', 'ask', 'schedule', 'message', 'task-input', 'other'] as const;

export type ToolKind = (typeof TOOL_KINDS)[number];

/** The shell languages a shell call's command is written in: a guard parses each by its own rules. */
export const SHELL_DIALECTS = ['bash', 'powershell'] as const;

export type ShellDialect = (typeof SHELL_DIALECTS)[number];

/**
 * A tool's answer as a hook may put a changed copy of it in its place: a record of fields (a shell's `stdout`), a list
 * (an MCP tool's content blocks) or text (an MCP tool's structured answer, as JSON text).
 */
export type ToolAnswer = JsonRecord | readonly unknown[] | string;

/** What every tool call carries, of whatever kind. */
interface ToolCallBase {
  /** The tool as the host names it: for a refusal's text and the logs, never for a decision. */
  readonly name: string;
  /** The call's input as the host sent it, for the few readers of a field no kind names. */
  readonly input: JsonRecord;
  /** The host's id of this one call, where it gives one. */
  readonly id?: string | undefined;
  /**
   * True for a call the host runs in the background, whose end a later notification reports; unset where the call
   * waits for its answer or the host runs nothing in the background.
   */
  readonly background?: true | undefined;
  /** What the tool answered, on the events that come after it ran. */
  readonly response?: unknown;
  /**
   * The answer a hook may put a changed copy of in its place (`HookReply.toolOutput`), which must keep the answer's
   * shape; unset where the host is not known to take a replacement for this call's answer.
   */
  readonly replaceable?: ToolAnswer | undefined;
  /**
   * The answer as the host hands it to hooks, where the host takes it from the model whole when a hook blocks after the
   * call (the block's reason in its place): a host that takes no replacement can still keep a secret from the model
   * this way (T5569). Unset where a block after the call leaves the answer in place, and where `replaceable` is set.
   */
  readonly withheldOnBlock?: unknown;
}

/** A command line handed to a shell. */
export interface ShellCall extends ToolCallBase {
  readonly kind: 'shell';
  readonly dialect: ShellDialect;
  /** The command as written; undefined when the call carries none. */
  readonly command: string | undefined;
  /**
   * Every text the shell may run for this call: the command as written and, where the host rewrites it on its way
   * to the shell, each rewritten text. A guard weighs each reading and takes the stricter verdict.
   */
  readonly readings: readonly string[];
  /**
   * Set where the host hands no hook what the command prints, so nothing the hooks do to an answer (its secrets masked,
   * T7670) reaches it. The guards judge the line as any other; no hook allows it in the person's place
   * (hooks/allowable-shell.ts), so the host's own permission check decides.
   */
  readonly outputUnseen?: true;
}

/** One file read. */
export interface ReadCall extends ToolCallBase {
  readonly kind: 'read';
  readonly path: string | undefined;
}

/** One text put in place of another in a file's text. */
export interface TextReplacement {
  readonly from: string;
  readonly to: string;
  /** Every place the text stands, not only the first. */
  readonly all: boolean;
}

/** What an edit does to its file's text: the whole text it leaves, or the replacements it makes, in order. */
export type TextChange =
  | { readonly kind: 'whole'; readonly text: string }
  | { readonly kind: 'replacements'; readonly replacements: readonly TextReplacement[] };

/** One file an edit writes, changes, moves or deletes. */
export interface EditedFile {
  /** The file as the call names it; undefined when its input names none. */
  readonly path: string | undefined;
  /** Every text the call writes into the file, in the input's order. */
  readonly texts: readonly string[];
  /**
   * The call as a change of the file's text; undefined when its input does not read as one (a field missing, an edit
   * of something other than the text, a delete or a move), so a reader cannot tell the text the call leaves.
   */
  readonly change: TextChange | undefined;
}

/**
 * Files written or changed. One host's edit tool touches one file, another's (a patch) several in one call, so a
 * guard reads every file: one it passes for a single file would let a second file of the same call by.
 */
export interface EditCall extends ToolCallBase {
  readonly kind: 'edit';
  /** At least one file, in the input's order. */
  readonly files: readonly EditedFile[];
}

/** A search of file names or of file contents. */
export interface SearchCall extends ToolCallBase {
  readonly kind: 'search';
  readonly path: string | undefined;
  readonly glob: string | undefined;
  /** Whether the answer shows lines of the files it matched, not only their names. */
  readonly showsContent: boolean;
  /**
   * Whether each match line of the answer opens with its file's path and line number (`<path>:<n>:`) when the call
   * searches a folder, as a spec of the host's real output holds; false where unproven, so the line's own text is
   * never taken for where it came from.
   */
  readonly linesNamePaths: boolean;
}

/** A page fetched or a web search. */
export interface WebCall extends ToolCallBase {
  readonly kind: 'web';
  readonly url: string | undefined;
}

/** A helper agent started. */
export interface HelperCall extends ToolCallBase {
  readonly kind: 'helper';
  /** The agent type the helper runs: the one the call names, else the host's default; undefined where neither is known. */
  readonly type: string | undefined;
}

/** A skill loaded. */
export interface SkillCall extends ToolCallBase {
  readonly kind: 'skill';
  readonly skill: string | undefined;
}

/** A message to another agent. */
export interface MessageCall extends ToolCallBase {
  readonly kind: 'message';
  /** The receiver's name, less any mark the host adds to tell two agents of one name apart; undefined when the call names none. */
  readonly to: string | undefined;
  /** The text sent; undefined for a call that sends none. */
  readonly text: string | undefined;
}

/** A stop of the turn to ask the human. */
export interface AskCall extends ToolCallBase {
  readonly kind: 'ask';
  /** What the human is asked for: an answer to a question, or a yes to a plan. */
  readonly asks: 'question' | 'plan';
  /** The call's first question as written; undefined when it carries none. */
  readonly question: string | undefined;
}

/** A call of a kind that carries no field of its own. */
export interface PlainCall extends ToolCallBase {
  readonly kind: 'schedule' | 'task-input' | 'other';
}

export type ToolCall = ShellCall | ReadCall | EditCall | SearchCall | WebCall | HelperCall | SkillCall | MessageCall | AskCall | PlainCall;

/**
 * The tools a host's model reads and searches files with outside the shell, as a notice names them (T7703). A guard
 * that refuses a call reaching a place it keeps points the session at the route left open, so it must name a tool
 * the session's host has: one host's tool name sent to a session of another names nothing it can call.
 */
export interface FileRoutes {
  /** The tool that reads one file, as a notice names it: `the Read tool`. */
  readonly read: string;
  /** The tool that searches the contents of files, as a notice names it: `the Grep tool`. */
  readonly search: string;
  /**
   * The line a session's fresh start is told when the host refuses an edit of a file the new context has not read
   * with {@link read}, in the host's own tool names; undefined when the host has no such rule.
   */
  readonly readBeforeEdit?: string | undefined;
}

/** The port that reads a host's tool call into a {@link ToolCall}. */
export interface ToolCallShape {
  /** The call of the tool the host names `name`, with the input it sent; a tool the host does not know is `other`. */
  normalize(name: string, input: JsonRecord): ToolCall;
  /**
   * The host's file read and search tools; left out where the model reads files through the shell alone, and the core
   * then names a shell line that only reads. Optional: a new member, so an adapter built before it still loads.
   */
  readonly fileRoutes?: FileRoutes | undefined;
}

export function isToolKind(value: unknown): value is ToolKind {
  return TOOL_KINDS.some((kind) => kind === value);
}

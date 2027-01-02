import { isRecord, isStringArray, stringField, type JsonRecord } from '../core/guards.ts';
import { TASK_ID } from '../register/model.ts';
import { checkInterfaceRange, INTERFACE_VERSION, parseInterfaceVersion } from './version.ts';

/** What an act can act on, each kind with the ids it goes by. */
export const ACTED_ON_IDS = { task: TASK_ID, meeting: /^M[1-9]\d{0,8}$/ } as const;
export type ActedOnKind = keyof typeof ACTED_ON_IDS;

/** At least 128 random bits as base64url text, or a UUID: made by the sender, never guessable, never used twice. */
export const ACT_ID = /^[A-Za-z0-9_-]{22,64}$/;
/** A command's words: one, or a group and its command (`inbox add`). Never a path, a quote or a shell sign. */
export const ACT_COMMAND = /^[a-z][a-z-]*(?: [a-z][a-z-]*)?$/;
/** A flag's or a switch's name, without its dashes. */
export const ACT_FLAG = /^[a-z][a-z0-9-]*$/;
/** An opaque revision: the reader only hands back what it was served. */
export const ACT_REVISION = /^[A-Za-z0-9_-]{1,64}$/;
/** An ISO instant in UTC, as `Date.prototype.toISOString` writes it. */
export const ACT_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** The most things one act may name, and the most words, flags or switches it may give. */
export const ACT_ITEMS_MAX = 64;
/** The longest positional or flag value, in characters. */
export const ACT_TEXT_MAX = 16_384;
/**
 * A positional: no dash at its start, which a command line would read as a flag, so none can name who acts past
 * {@link ACTOR_FLAGS}. Tabs and line ends are its only control characters.
 */
export const ACT_POSITIONAL = /^(?!-)[^\x00-\x08\x0B-\x1F\x7F-\x9F]*$/;
/** A flag's value: no two dashes at its start, which the command line refuses too, and a positional's characters. */
export const ACT_VALUE = /^(?!--)[^\x00-\x08\x0B-\x1F\x7F-\x9F]*$/;

/**
 * The flags that say who acts, in which team or under which host: the ones any command takes. All of it comes from the
 * channel, never from a field, so an act naming one of these is refused before any command reads it.
 */
export const ACTOR_FLAGS: readonly string[] = ['session', 'team', 'host', 'host-event'];

export const ACT_KEYS = ['interface', 'message', 'id', 'at', 'command', 'args', 'on'] as const;
export const ACT_ARGS_KEYS = ['positionals', 'flags', 'switches'] as const;
export const ACTED_ON_KEYS = ['kind', 'id', 'revision'] as const;

/** One thing an act acts on, at the revision its sender saw. The core refuses the act when that moved since. */
export interface ActedOn {
  readonly kind: ActedOnKind;
  readonly id: string;
  readonly revision: string;
}

/** A command's typed arguments. There is no place for the words after `--`: no act carries another command line. */
export interface ActArgs {
  readonly positionals: readonly string[];
  readonly flags: Readonly<Record<string, string>>;
  readonly switches: readonly string[];
}

/** One command for the core to run once. It holds no actor: see {@link ACTOR_FLAGS}. */
export interface Act {
  readonly interface: string;
  readonly message: 'act';
  /** The core runs an id at most once; a repeat is answered with the first result. */
  readonly id: string;
  /** When the sender made it, so an act older than the ids the core keeps is refused, never run again. */
  readonly at: string;
  readonly command: string;
  readonly args: ActArgs;
  /** Empty for an act on nothing that exists yet, such as `add`. */
  readonly on: readonly ActedOn[];
}

/** An act read from outside, or the one line saying why it is none. The line never repeats what was sent. */
export type ReadAct = { readonly act: Act } | { readonly problem: string };

/** Reads an act from untrusted JSON. A field it does not know is refused: what it may mean to the sender is unknown. */
export function readAct(value: unknown): ReadAct {
  if (!isRecord(value)) {
    return { problem: 'an act is a JSON object' };
  }
  if (!hasOnly(value, ACT_KEYS)) {
    return { problem: `an act holds only ${ACT_KEYS.join(', ')}` };
  }
  const version = stringField(value, 'interface');
  const asked = version === undefined ? undefined : parseInterfaceVersion(version);
  if (version === undefined || asked === undefined) {
    return { problem: 'interface is the version the act is written in, as major.minor' };
  }
  const range = checkInterfaceRange(asked);
  if (!range.served) {
    return { problem: range.reason };
  }
  if (value['message'] !== 'act') {
    return { problem: 'message is act' };
  }
  const id = matching(value, 'id', ACT_ID);
  if (id === undefined) {
    return { problem: 'id is 22 to 64 letters, digits, - or _' };
  }
  const at = matching(value, 'at', ACT_INSTANT);
  if (at === undefined || Number.isNaN(Date.parse(at))) {
    return { problem: 'at is an ISO instant in UTC, with milliseconds' };
  }
  const command = matching(value, 'command', ACT_COMMAND);
  if (command === undefined) {
    return { problem: 'command is the words of one teamrig command' };
  }
  const args = readArgs(value['args']);
  if ('problem' in args) {
    return args;
  }
  const on = readActedOn(value['on']);
  if (on === undefined) {
    return { problem: `on is a list of up to ${ACT_ITEMS_MAX} things, each once, with only ${ACTED_ON_KEYS.join(', ')}` };
  }
  return { act: { interface: version, message: 'act', id, at, command, args: args.args, on } };
}

/**
 * Why the core ran nothing. `reused`: the id was used for another act; `expired`: older than the ids the core keeps;
 * `ahead`: dated past the core's clock, so it would outlive its id; `full`: no room to keep one more id, and none is
 * dropped early for it.
 */
export const ACT_REFUSALS = ['invalid', 'not-allowed', 'reused', 'expired', 'ahead', 'full'] as const;
export type ActRefusal = (typeof ACT_REFUSALS)[number];

/** A thing that moved since the sender saw it, at its revision now; null when it is gone. */
export interface MovedThing {
  readonly kind: ActedOnKind;
  readonly id: string;
  readonly revision: string | null;
}

/** What the command gave, as the command line gives it: a refusal by the command's own rules is a `ran` with its exit. */
export interface ActRun {
  readonly exit: number;
  readonly out: readonly string[];
  readonly err: readonly string[];
}

/**
 * `failed`: the command ended, but the core cannot vouch for what it did, as when it never checked the revisions the act
 * named. `unknown`: the act was started once and its result was lost, as by a restart. Either may have taken effect, so
 * neither is run again, and the reason of a `failed` says so to the person who reads it.
 */
export const ACT_OUTCOMES = ['ran', 'moved', 'refused', 'failed', 'unknown'] as const;
export type ActOutcome =
  | ({ readonly outcome: 'ran' } & ActRun)
  | { readonly outcome: 'moved'; readonly moved: readonly MovedThing[] }
  | { readonly outcome: 'refused'; readonly refusal: ActRefusal; readonly reason: string }
  | { readonly outcome: 'failed'; readonly reason: string }
  | { readonly outcome: 'unknown' };

/** The answer to an act. `id` is null when what came held no readable id. */
export type ActAnswer = { readonly interface: string; readonly message: 'act-answer'; readonly id: string | null } & ActOutcome;

export function actAnswer(id: string | null, outcome: ActOutcome): ActAnswer {
  return { ...outcome, interface: INTERFACE_VERSION, message: 'act-answer', id };
}

function readArgs(value: unknown): { readonly args: ActArgs } | { readonly problem: string } {
  const problem = `args holds ${ACT_ARGS_KEYS.join(', ')}, each up to ${ACT_ITEMS_MAX}, a flag's value as text`;
  if (!isRecord(value) || !hasOnly(value, ACT_ARGS_KEYS)) {
    return { problem };
  }
  const { positionals, flags: given, switches } = value;
  if (!isStringArray(positionals) || !isRecord(given) || !isStringArray(switches)) {
    return { problem };
  }
  const flags: [string, string][] = [];
  for (const [name, text] of Object.entries(given)) {
    if (typeof text !== 'string') {
      return { problem };
    }
    flags.push([name, text]);
  }
  if ([positionals, flags, switches].some((list) => list.length > ACT_ITEMS_MAX)) {
    return { problem };
  }
  const names = [...flags.map(([name]) => name), ...switches];
  if (!names.every((name) => ACT_FLAG.test(name)) || new Set(names).size !== names.length) {
    return { problem: 'a flag or switch goes by its name without dashes, each given once' };
  }
  if (names.some((name) => ACTOR_FLAGS.includes(name))) {
    return { problem: `who acts comes from the channel: an act gives no ${ACTOR_FLAGS.join(', ')}` };
  }
  if (!positionals.every((text) => isText(text, ACT_POSITIONAL)) || !flags.every(([, text]) => isText(text, ACT_VALUE))) {
    return { problem: `a text has up to ${ACT_TEXT_MAX} characters, no control character, and no dashes at its start` };
  }
  return { args: { positionals, flags: Object.fromEntries(flags), switches } };
}

/** Counts characters as JSON Schema's `maxLength` does, so the schema and this reader take the same texts. */
function isText(text: string, pattern: RegExp): boolean {
  return pattern.test(text) && [...text].length <= ACT_TEXT_MAX;
}

function readActedOn(value: unknown): readonly ActedOn[] | undefined {
  if (!Array.isArray(value) || value.length > ACT_ITEMS_MAX) {
    return undefined;
  }
  const items: readonly unknown[] = value;
  const on: ActedOn[] = [];
  for (const item of items) {
    const thing = readThing(item);
    if (thing === undefined || on.some((held) => held.kind === thing.kind && held.id === thing.id)) {
      return undefined;
    }
    on.push(thing);
  }
  return on;
}

function readThing(value: unknown): ActedOn | undefined {
  if (!isRecord(value) || !hasOnly(value, ACTED_ON_KEYS)) {
    return undefined;
  }
  const kind = stringField(value, 'kind');
  if (kind === undefined || !isActedOnKind(kind)) {
    return undefined;
  }
  const id = matching(value, 'id', ACTED_ON_IDS[kind]);
  const revision = matching(value, 'revision', ACT_REVISION);
  return id === undefined || revision === undefined ? undefined : { kind, id, revision };
}

function isActedOnKind(text: string): text is ActedOnKind {
  return Object.hasOwn(ACTED_ON_IDS, text);
}

function hasOnly(record: JsonRecord, keys: readonly string[]): boolean {
  return Object.keys(record).every((key) => keys.includes(key));
}

function matching(record: JsonRecord, key: string, pattern: RegExp): string | undefined {
  const text = stringField(record, key);
  return text !== undefined && pattern.test(text) ? text : undefined;
}

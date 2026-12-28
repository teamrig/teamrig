import type { KitConfig } from '../../config/types.ts';
import type { TeamPaths } from '../../core/home.ts';
import { SecretScanner } from '../../core/secrets.ts';
import type { HookEvent, StartKind } from '../../ports/host/index.ts';
import type { PromptOrigin } from '../../refresh/state.ts';
import { LastTypedStore } from '../../sessions/last-typed.ts';
import { cappedText, type PromptSender, type TurnLogEntry, type TurnLogKind } from '../../turn-log/entry.ts';
import { REPLY_TAIL_BYTES, replyOf, type Reply } from '../../turn-log/reply.ts';
import { TurnLog } from '../../turn-log/store.ts';
import { WakePrompts } from '../../wake/prompts.ts';
import { transcriptsIfKept } from '../host.ts';
import type { CliRuntime } from '../runtime.ts';

/** The team session a hook logs for. */
export interface TurnLogScope {
  readonly config: KitConfig;
  readonly paths: Pick<TeamPaths, 'turnLog' | 'wake'>;
  readonly id: string;
}

/** What one entry says, before its text is redacted and capped. */
interface Said {
  readonly kind: TurnLogKind;
  readonly claude: string;
  readonly text: string;
  readonly cut?: boolean;
  readonly upTo?: string;
  readonly from?: PromptSender;
}

/** What a session start logs: a clear or a compaction, which wipe what the tab showed. */
const WIPES: Readonly<Partial<Record<StartKind, string>>> = { cleared: 'context cleared (/clear)', compacted: 'context compacted' };

function entryOf(runtime: CliRuntime, scope: TurnLogScope, said: Said): TurnLogEntry {
  const { text, cut } = cappedText(new SecretScanner(scope.config.register.secretPatterns).redact(said.text));
  return {
    at: new Date(runtime.clock.now()).toISOString(),
    kind: said.kind,
    text,
    claude: said.claude,
    ...(cut || said.cut === true ? { truncated: true } : {}),
    ...(said.upTo === undefined ? {} : { upTo: said.upTo }),
    ...(said.from === undefined ? {} : { from: said.from }),
  };
}

function logOf(runtime: CliRuntime, scope: TurnLogScope): TurnLog {
  return new TurnLog(runtime.files, scope.paths.turnLog);
}

/**
 * A prompt sent in a team session's tab: its text, whether teamrig submitted it (a wake, or the first prompt it passed),
 * and whether the host did (a background task's notice, another session's message).
 */
export interface SentPrompt {
  readonly tab: string;
  readonly text: string;
  readonly woke: boolean;
  readonly byHost: boolean;
  /** For teamrig's wake sent through a pending restart, that restart's request time (#2996): the prompt leaves it armed. */
  readonly throughRestart?: string;
}

/**
 * The prompt of a UserPromptSubmit, told the person's from teamrig's: the wake teamrig answered that tab with is taken
 * once, so the same text typed again is the person's. Undefined for no tab or an empty prompt.
 */
export async function sentPromptOf(runtime: CliRuntime, wake: string, id: string, { session, prompt, hostPrompt }: Pick<HookEvent, 'session' | 'prompt' | 'hostPrompt'>): Promise<SentPrompt | undefined> {
  if (session === undefined || prompt === undefined || prompt.trim() === '') {
    return undefined;
  }
  // The host's own prompt is never teamrig's wake, so it leaves the kept wake for the prompt that is.
  const kept = hostPrompt ? undefined : await new WakePrompts(runtime.files, wake).take(id, { tab: session, text: prompt });
  const throughRestart = kept?.throughRestart;
  return { tab: session, text: prompt, woke: kept !== undefined, byHost: hostPrompt, ...(throughRestart === undefined ? {} : { throughRestart }) };
}

/** A peer's message as the host hands it to the session, with the sending session when it names one. */
const PEER_MESSAGE = /^<cross-session-message\b(?:[^>]*\bfrom="([^"]*)")?/;

/**
 * Where a sent prompt came from (#706): teamrig's wake of the tab (`sentPromptOf` took the text it kept for the tab, so
 * it marks one prompt only), a peer's message by its tag, as the usage meter reads a peer turn, or else a person's.
 */
export function promptOriginOf(sent: SentPrompt | undefined): PromptOrigin {
  if (sent === undefined) {
    return { kind: 'person' };
  }
  if (sent.woke) {
    return { kind: 'wake' };
  }
  const peer = PEER_MESSAGE.exec(sent.text.trimStart());
  return peer === null ? { kind: 'person' } : { kind: 'peer', from: peer[1] ?? null };
}

/** Who submitted a sent prompt when no person typed it; undefined for a person's. */
function senderOf({ woke, byHost }: SentPrompt): PromptSender | undefined {
  if (woke) {
    return 'teamrig';
  }
  return byHost ? 'host' : undefined;
}

/** UserPromptSubmit: the prompt sent in the tab, marked `from` when teamrig (a wake) or the AI CLI itself submitted it; nothing with the log off. */
export async function logPrompt(runtime: CliRuntime, scope: TurnLogScope, sent: SentPrompt): Promise<void> {
  if (!scope.config.turnLog.enabled) {
    return;
  }
  const from = senderOf(sent);
  const said: Said = { kind: 'prompt', claude: sent.tab, text: sent.text, ...(from === undefined ? {} : { from }) };
  await logOf(runtime, scope).append(scope.id, entryOf(runtime, scope, said));
}

/**
 * UserPromptSubmit: a prompt the person typed marks its session the one they last typed in, for a UI to follow (T5101);
 * one teamrig or the host submitted does not (T5388).
 */
export async function noteLastTyped(runtime: CliRuntime, paths: Pick<TeamPaths, 'kitHome' | 'team'>, id: string, sent: SentPrompt): Promise<void> {
  if (sent.woke || sent.byHost) {
    return;
  }
  const at = new Date(runtime.clock.now()).toISOString();
  await new LastTypedStore(runtime.files, paths.kitHome).write({ team: paths.team, session: id, tab: sent.tab, at });
}

/** A reply to log: its text, whether its start is missing, and the last transcript entry it took, when known. */
interface ReplyText {
  readonly text: string;
  readonly cut: boolean;
  readonly upTo: string | undefined;
}

/**
 * The turn's reply from the transcript, ending with the last reply the turn end's hook event names when the
 * transcript does not hold it yet; undefined when the turn wrote no text.
 * A reply of that message alone keeps `after`, the last entry an earlier reply took.
 */
function replyWithLast(reply: Reply | undefined, last: string | undefined, after: string | undefined): ReplyText | undefined {
  const base = reply === undefined ? undefined : { text: reply.text, cut: reply.cut, upTo: reply.upTo };
  const message = last?.trim();
  if (message === undefined || message === '' || base?.text.trimEnd().endsWith(message) === true) {
    return base;
  }
  return base === undefined ? { text: message, cut: false, upTo: after } : { ...base, text: `${base.text}\n\n${message}` };
}

/**
 * A turn's end: the reply the person saw since the last one logged. A stop that a hook sent back ends part of
 * a turn, so a later stop of the same turn starts after the last entry this one took (`upTo`). On a host whose
 * transcript teamrig cannot read, the reply is the last reply the event names alone.
 */
export async function logReply(runtime: CliRuntime, scope: TurnLogScope, { session: claude, transcript, lastReply }: Pick<HookEvent, 'session' | 'transcript' | 'lastReply'>): Promise<void> {
  if (!scope.config.turnLog.enabled || claude === undefined) {
    return;
  }
  const log = logOf(runtime, scope);
  const last = await log.last(scope.id);
  const after = last?.kind === 'reply' && last.claude === claude ? last.upTo : undefined;
  const reader = transcriptsIfKept(runtime);
  const tail = reader === undefined || transcript === undefined ? undefined : await runtime.files.readTail(transcript, REPLY_TAIL_BYTES);
  const fromTranscript = reader === undefined || tail === undefined ? undefined : replyOf(reader, tail, after, Buffer.byteLength(tail, 'utf8') < REPLY_TAIL_BYTES);
  const reply = replyWithLast(fromTranscript, lastReply, after);
  if (reply === undefined) {
    return;
  }
  const { text, cut, upTo } = reply;
  await log.append(scope.id, entryOf(runtime, scope, { kind: 'reply', claude, text, cut, ...(upTo === undefined ? {} : { upTo }) }));
}

/**
 * SessionStart: marks a /clear or a compaction, which wipe what the tab showed, and removes every session's
 * hours past `turnLog.keepHours` (folder listings only).
 */
export async function logStart(runtime: CliRuntime, scope: TurnLogScope, { session, start }: Pick<HookEvent, 'session' | 'start'>): Promise<void> {
  if (!scope.config.turnLog.enabled) {
    return;
  }
  const log = logOf(runtime, scope);
  const wipe = start === undefined ? undefined : WIPES[start];
  if (session !== undefined && wipe !== undefined) {
    await log.append(scope.id, entryOf(runtime, scope, { kind: 'clear', claude: session, text: wipe }));
  }
  await log.prune(runtime.clock.now(), scope.config.turnLog.keepHours);
}

import { hostname } from 'node:os';
import { join } from 'node:path';
import type { NoticeKind } from '../chat/kind.ts';
import { ALERTS_SENDER, ChatNotices, type NoticeSender, type RaiseResult } from '../chat/service.ts';
import { startChats } from '../chat/start.ts';
import type { KitConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import { errorMessage, isRecord } from '../core/guards.ts';
import { SecretScanner } from '../core/secrets.ts';
import { postLine } from '../inbox/inbox.ts';
import { inboxDepsOf } from './commands/inbox.ts';
import { fileLockOf } from './file-locks.ts';
import { openKit, teamZone } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * Raises one chat notice (#2473 slice 1, #2806 deliverable 8) where a local notice is raised today, beside it and
 * never in its place: the needs-you notice, the owner's decision batch, a blocker the lead sets, a page and a
 * meeting's notice. The caller names who sends (D1: the team's lead, or the host's alert jobs) and the notice's
 * structured fields; the team, the connectors, the caps and every rule are core's (src/chat/). It never throws: a
 * chat app that is down must not stop the local notice, so what went wrong is told to the lead and returned.
 */

/** What one raise came to: `off` when the team configures no connector at all, so nothing was loaded. */
export type ChatRaise = RaiseResult | { readonly kind: 'off' } | { readonly kind: 'error'; readonly reason: string };

export interface ChatEvent {
  readonly kind: NoticeKind;
  readonly task?: string;
  readonly fields: Readonly<Record<string, string | number>>;
}

/** The team's lead as a notice's sender: its name on the notice's line, its id in the notice table. */
export function leadSender(config: Pick<KitConfig, 'roles'>, nameOf: (id: string) => string | undefined): NoticeSender {
  const { lead } = config.roles;
  return { kind: 'lead', session: nameOf(lead) ?? lead, sessionId: lead };
}

/** A page's ids: where the failure is (the host's or connector's id) and what fails (`login-expired`). */
export interface PageFields {
  readonly source: string;
  readonly failure: string;
  readonly hours?: number;
}

/**
 * A page notice (#2806) beside the owner's webhook page, from the host's alert job, on `team`'s own chat config: a
 * page raised where no kit opens has nothing to read its connectors from, and goes by webhook alone.
 */
export async function raiseChatPage(runtime: CliRuntime, team: string, fields: PageFields): Promise<ChatRaise> {
  try {
    const { paths, load } = await openKit(runtime, team);
    return load.status === 'loaded' ? await raiseChatNotice(runtime, paths, load.config, { kind: 'alerts' }, { kind: 'page', fields: { ...fields } }) : { kind: 'off' };
  } catch (error) {
    return { kind: 'error', reason: errorMessage(error) };
  }
}

/** The team's chat state folder: the outbox, its lock and the notice table. */
export function chatDirOf(paths: Pick<TeamPaths, 'state'>): string {
  return join(paths.state, 'chat');
}

/** The machine's names a notice must never carry: its full host name and its first label. */
function machineNames(): readonly string[] {
  const full = hostname().trim();
  const short = full.split('.')[0] ?? full;
  return [...new Set([full, short].filter((name) => name.length >= 3))];
}

/** The lead's line from the chat path, posted to its inbox without a wake: the chat is beside the inbox, never above it. */
async function tellLeadOf(runtime: CliRuntime, paths: TeamPaths, config: KitConfig, scanner: SecretScanner, line: string): Promise<void> {
  await postLine(inboxDepsOf(runtime, paths).inboxes, scanner, { to: config.roles.lead, from: ALERTS_SENDER, text: line, now: new Date(runtime.clock.now()) });
}

interface Opened {
  readonly notices: ChatNotices;
  /** Lines for the lead on each connector that did not load or start. */
  readonly faults: readonly string[];
  readonly ready: number;
}

/** The team's chat connectors built and started, and the service over them. */
async function openChats(runtime: CliRuntime, paths: TeamPaths, config: KitConfig, scanner: SecretScanner): Promise<Opened> {
  const built = await runtime.chats.ports(config, { run: runtime.run, http: runtime.http, credentials: runtime.credentials, env: runtime.env, scanner, stamp: false });
  const started = await startChats(built.ports);
  const dir = chatDirOf(paths);
  const notices = new ChatNotices({
    scanner,
    hostNames: machineNames(),
    zone: teamZone(config, runtime),
    aliases: config.chat.aliases,
    files: runtime.files,
    lock: fileLockOf(runtime, join(dir, 'outbox.lock'), config.lock),
    clock: runtime.clock,
    dir,
    caps: config.chat.caps,
    notices: config.chat.notices,
    connectors: started.ready,
    tellLead: (line) => tellLeadOf(runtime, paths, config, scanner, line),
  });
  return { notices, faults: [...built.problems, ...started.lines], ready: Object.keys(started.ready).length };
}

/** Raises `event` from `sender`; see the module comment. */
export async function raiseChatNotice(
  runtime: CliRuntime,
  paths: TeamPaths,
  config: KitConfig,
  sender: NoticeSender,
  event: ChatEvent,
): Promise<ChatRaise> {
  if (Object.keys(config.connectors).length === 0) {
    return { kind: 'off' };
  }
  const scanner = new SecretScanner(config.register.secretPatterns);
  try {
    const opened = await openChats(runtime, paths, config, scanner);
    const session = sender.kind === 'lead' ? sender.session : ALERTS_SENDER;
    const result = await opened.notices.raise(sender, { kind: event.kind, team: paths.team, session, ...(event.task === undefined ? {} : { task: event.task }), fields: event.fields });
    // A connector that did not start is told only when the notice could not go: a steady fault is not a line per event.
    if (result.kind === 'unrouted') {
      for (const line of opened.faults) {
        await tellLeadOf(runtime, paths, config, scanner, line);
      }
    }
    return result;
  } catch (error) {
    const reason = errorMessage(error);
    await tellLeadOf(runtime, paths, config, scanner, `chat notice not sent: ${reason}`).catch(() => undefined);
    return { kind: 'error', reason };
  }
}

/**
 * Sends what the outbox holds once its digest window or the hour's cap has room: a digest held after the first goes
 * only on a later flush. Run from a hook that ticks in every tab; it reads one file and returns while nothing waits,
 * so a team with no chat connector, or an empty outbox, loads no adapter. Never throws.
 */
export async function flushChatOutbox(runtime: CliRuntime, paths: TeamPaths, config: KitConfig): Promise<number> {
  if (Object.keys(config.connectors).length === 0 || !(await outboxWaits(runtime, paths))) {
    return 0;
  }
  try {
    const opened = await openChats(runtime, paths, config, new SecretScanner(config.register.secretPatterns));
    return opened.ready === 0 ? 0 : (await opened.notices.flush()).sent;
  } catch {
    // The next tick tries again; a raise tells the lead what is wrong.
    return 0;
  }
}

/** Whether the outbox file holds a pending notice or a delivery, read without the lock: a hint, the flush rereads it. */
async function outboxWaits(runtime: CliRuntime, paths: TeamPaths): Promise<boolean> {
  try {
    const text = await runtime.files.read(join(chatDirOf(paths), 'outbox.json'));
    if (text === undefined) {
      return false;
    }
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) && ((Array.isArray(parsed['pending']) && parsed['pending'].length > 0) || (Array.isArray(parsed['deliveries']) && parsed['deliveries'].length > 0));
  } catch {
    return false;
  }
}

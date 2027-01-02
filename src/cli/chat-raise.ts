import { hostname } from 'node:os';
import { join } from 'node:path';
import { testNewCredentials } from '../chat/new-credential.ts';
import { ALERTS_SENDER, NOTICE_KIND_SPECS, type NoticeKind } from '../chat/kind.ts';
import { chatDirOf } from '../chat/places.ts';
import { ChatNotices, type ChatNoticeDeps, type NoticeCaller, type RaiseResult } from '../chat/service.ts';
import { startChats } from '../chat/start.ts';
import type { Roster } from '../config/roster.ts';
import type { KitConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import { errorMessage, isRecord } from '../core/guards.ts';
import { SecretScanner } from '../core/secrets.ts';
import { postLine } from '../inbox/inbox.ts';
import { markedSessionOf } from './commands/hook-input.ts';
import { inboxDepsOf } from './inbox-deps.ts';
import { fileLockOf } from './file-locks.ts';
import { identityOf } from './host.ts';
import { openKit, rosterOf, teamZone } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * Raises one chat notice (#2473 slice 1, #2806 deliverable 8) where a local notice is raised today, beside it and
 * never in its place: the needs-you notice, the owner's decision batch, a blocker the lead sets, a page and a
 * meeting's notice. The caller names the kind and the notice's structured fields, never who sends: the kind says that
 * (D1), and a lead's kind goes only from the tab bound to the lead. The connectors, the caps and every rule are core's
 * (src/chat/). It never throws: a chat app that is down must not stop the local notice, so what went wrong is told to
 * the lead and returned.
 */

/** What one raise came to: `off` when the team configures no connector at all, so nothing was loaded. */
export type ChatRaise = RaiseResult | { readonly kind: 'off' } | { readonly kind: 'error'; readonly reason: string };

export interface ChatEvent {
  readonly kind: NoticeKind;
  readonly task?: string;
  readonly fields: Readonly<Record<string, string | number>>;
}

/** The team a notice goes out for: its folders, its config, and its sessions by name. */
export interface ChatTeam {
  readonly paths: TeamPaths;
  readonly config: KitConfig;
  readonly roster: Roster;
}

/**
 * Who raises a notice of `kind`. An alert kind is raised by teamrig's own jobs alone. A lead kind is the lead's only
 * when the host's session this run works for is bound to it; `--session` and `$TEAMRIG_SESSION` are the caller's own
 * words, so they never count, and a run with no bound session is a worker's.
 */
async function callerOf(runtime: CliRuntime, team: ChatTeam, kind: NoticeKind): Promise<NoticeCaller> {
  if (NOTICE_KIND_SPECS[kind].sender === 'alerts') {
    return 'alerts';
  }
  const bound = await markedSessionOf(runtime, team, team.roster, identityOf(runtime).sessionId ?? null);
  return bound === team.config.roles.lead ? 'lead' : 'worker';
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
    const kit = await openKit(runtime, team);
    if (kit.load.status !== 'loaded') {
      return { kind: 'off' };
    }
    const { config } = kit.load;
    return await raiseChatNotice(runtime, { paths: kit.paths, config, roster: await rosterOf(runtime, kit, config) }, { kind: 'page', fields: { ...fields } });
  } catch (error) {
    return { kind: 'error', reason: errorMessage(error) };
  }
}

/** The machine's names a notice must never carry: its full host name and its first label. */
function machineNames(): readonly string[] {
  const full = hostname().trim();
  const short = full.split('.')[0] ?? full;
  return [...new Set([full, short].filter((name) => name.length >= 3))];
}

/** The lead's line from the chat path, posted to its inbox without a wake: the chat is beside the inbox, never above it. */
async function tellLeadOf(runtime: CliRuntime, { paths, config }: ChatTeam, scanner: SecretScanner, line: string): Promise<void> {
  await postLine(inboxDepsOf(runtime, paths).inboxes, scanner, { to: config.roles.lead, from: ALERTS_SENDER, text: line, now: new Date(runtime.clock.now()) });
}

interface Opened {
  readonly notices: ChatNotices;
  /** Lines for the lead on each connector that did not load or start. */
  readonly faults: readonly string[];
  readonly ready: number;
}

/** The team's chat connectors built and started, each new credential's test notice sent, and the service over them. */
async function openChats(runtime: CliRuntime, team: ChatTeam, scanner: SecretScanner): Promise<Opened> {
  const { paths, config, roster } = team;
  const { lead } = config.roles;
  const built = await runtime.chats.ports(config, { run: runtime.run, http: runtime.http, credentials: runtime.credentials, env: runtime.env, scanner, stamp: false });
  const started = await startChats(built.ports);
  const dir = chatDirOf(paths);
  const deps: ChatNoticeDeps = {
    scanner,
    hostNames: machineNames(),
    zone: teamZone(config, runtime),
    aliases: config.chat.aliases,
    files: runtime.files,
    lock: fileLockOf(runtime, join(dir, 'outbox.lock'), config.lock),
    clock: runtime.clock,
    dir,
    team: paths.team,
    leadId: lead,
    leadName: roster.nameOf(lead) ?? lead,
    caps: config.chat.caps,
    notices: config.chat.notices,
    connectors: started.ready,
    tellLead: (line) => tellLeadOf(runtime, team, scanner, line),
  };
  await testNewCredentials(started.credentials, deps);
  return { notices: new ChatNotices(deps), faults: [...built.problems, ...started.lines], ready: Object.keys(started.ready).length };
}

/** Raises `event` for `team`; see the module comment. */
export async function raiseChatNotice(runtime: CliRuntime, team: ChatTeam, event: ChatEvent): Promise<ChatRaise> {
  const { paths, config } = team;
  if (Object.keys(config.connectors).length === 0) {
    return { kind: 'off' };
  }
  const scanner = new SecretScanner(config.register.secretPatterns);
  try {
    const opened = await openChats(runtime, team, scanner);
    const by = await callerOf(runtime, team, event.kind);
    const result = await opened.notices.raise(by, { kind: event.kind, team: paths.team, ...(event.task === undefined ? {} : { task: event.task }), fields: event.fields });
    // A connector that did not start is told only when the notice could not go: a steady fault is not a line per event.
    if (result.kind === 'unrouted') {
      for (const line of opened.faults) {
        await tellLeadOf(runtime, team, scanner, line);
      }
    }
    return result;
  } catch (error) {
    const reason = errorMessage(error);
    await tellLeadOf(runtime, team, scanner, `chat notice not sent: ${reason}`).catch(() => undefined);
    return { kind: 'error', reason };
  }
}

/**
 * Sends what the outbox holds once its digest window or the hour's cap has room: a digest held after the first goes
 * only on a later flush. Run from a hook that ticks in every tab; it reads one file and returns while nothing waits,
 * so a team with no chat connector, or an empty outbox, loads no adapter. Never throws.
 */
export async function flushChatOutbox(runtime: CliRuntime, team: ChatTeam): Promise<number> {
  if (Object.keys(team.config.connectors).length === 0 || !(await outboxWaits(runtime, team.paths))) {
    return 0;
  }
  try {
    const opened = await openChats(runtime, team, new SecretScanner(team.config.register.secretPatterns));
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

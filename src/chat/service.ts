import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import type { Clock, Mutex } from '../core/lock.ts';
import type { ChatCapsConfig, ChatConfig } from '../config/types.ts';
import type { ChatPort, ChatSend } from '../plugin-api/chat.ts';
import type { NoticeKind } from './kind.ts';
import { buildNotice, type BuildDeps, type NoticeInput } from './notice.ts';
import { EMPTY_OUTBOX, isOutboxState, MAX_RETRIES, planOutbox, takeDue, type Delivery, type OutboxState } from './outbox.ts';
import { unsafeShape } from './redact.ts';
import { appendNoticeRows, readNoticeRows, type NoticeRow } from './table.ts';

/**
 * Sends the team's chat notices (#2473 slice 1): the one way a notice leaves the machine. Only a team's lead and the
 * host's alert jobs send (D1); a worker reaches the user through its leader. A notice goes to the chat connectors its
 * kind is mapped to (option C), through the outbox's caps and digests; a connector's `retry-after` is waited out, a
 * `refused`, `unknown` or `failed` send is told to the sender's lead once and never sent again (an `unknown` one may
 * have arrived, so a resend could double it), save that a body whose marks the app refused goes once more as plain
 * text. Each message is checked once more just before it goes, and each message taken is a row of the notice table.
 * The local notices stay as they are: this is beside them, never in their place.
 */

/** Who raises a notice. */
export type NoticeSender =
  | { readonly kind: 'lead'; readonly session: string; readonly sessionId: string }
  | { readonly kind: 'alerts' }
  | { readonly kind: 'worker'; readonly session: string };

/** The session name the host's alert jobs send as. */
export const ALERTS_SENDER = 'alerts';

/** The sender of `session`: the team's lead is one, any other session a worker. */
export function senderOfSession(session: string, sessionId: string, lead: string): NoticeSender {
  return session === lead ? { kind: 'lead', session, sessionId } : { kind: 'worker', session };
}

/**
 * The chat connectors a notice of `kind` goes to: the ids `chat.notices` names for it among the configured chat
 * connectors; with the map empty and exactly one chat connector configured, that one for every kind.
 */
export function connectorsFor(kind: NoticeKind, notices: ChatConfig['notices'], configured: readonly string[]): readonly string[] {
  if (Object.keys(notices).length === 0) {
    return configured.length === 1 ? configured : [];
  }
  return (notices[kind] ?? []).filter((id) => configured.includes(id));
}

export interface ChatNoticeDeps extends BuildDeps {
  readonly files: Files;
  /** Held around each read and write of the outbox and the table. */
  readonly lock: Mutex;
  readonly clock: Clock;
  /** The tree's chat state folder: the outbox and the notice table. */
  readonly dir: string;
  readonly caps: ChatCapsConfig;
  readonly notices: ChatConfig['notices'];
  /** The configured chat connectors, built, by id. */
  readonly connectors: Readonly<Record<string, ChatPort>>;
  /** Tells the sender's lead one line: a notice refused, or a send refused or failed. */
  readonly tellLead: (line: string) => Promise<void>;
}

export type RaiseResult =
  | { readonly kind: 'queued'; readonly notice: string; readonly connectors: readonly string[] }
  /** No chat connector takes the kind: nothing leaves, the local notice stays. */
  | { readonly kind: 'unrouted' }
  | { readonly kind: 'refused'; readonly reason: string };

export interface FlushReport {
  readonly sent: number;
  readonly waiting: number;
  readonly reported: number;
}

const WORKER_REFUSAL = "only a team's lead and the host's alert jobs send chat notices; a worker reaches the user through its leader";
const MAX_RETRY_SECONDS = 3600;

function outboxPath(dir: string): string {
  return join(dir, 'outbox.json');
}

/**
 * The outbox as written, or an empty one numbered past every notice of the table when it is missing or unreadable.
 * An unreadable one loses the notices and deliveries it held, so the lead is told; every caller writes the outbox back
 * under the same lock, so the line goes once.
 */
async function readOutbox(deps: ChatNoticeDeps): Promise<OutboxState> {
  const text = await deps.files.read(outboxPath(deps.dir));
  let parsed: unknown;
  try {
    parsed = text === undefined ? undefined : JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (isOutboxState(parsed)) {
    return parsed;
  }
  if (text !== undefined) {
    await deps.tellLead('chat outbox could not be read, so its waiting notices and deliveries were lost; new notices number on past the notice table');
  }
  const rows = await readNoticeRows(deps.files, deps.dir);
  const highest = rows.reduce((top, row) => Math.max(top, Number(row.notice.slice(1)) || 0), 0);
  return { ...EMPTY_OUTBOX, nextId: highest + 1 };
}

async function writeOutbox(deps: ChatNoticeDeps, state: OutboxState): Promise<void> {
  await deps.files.write(outboxPath(deps.dir), `${JSON.stringify(state)}\n`);
}

/** The app's reason, cut to one short line with any secret shape redacted: it goes into the lead's inbox. */
function reasonLine(reason: string, deps: ChatNoticeDeps): string {
  return deps.scanner.redact(reason.replace(/\s+/g, ' ').trim()).slice(0, 200);
}

function noticeIds(delivery: Delivery): string {
  return delivery.notices.map((ref) => `N${ref.id}`).join(', ');
}

export class ChatNotices {
  private readonly deps: ChatNoticeDeps;

  constructor(deps: ChatNoticeDeps) {
    this.deps = deps;
  }

  /** Raises one notice from `sender`: refused for a worker or a notice that fails its check, else queued and flushed. */
  async raise(sender: NoticeSender, input: NoticeInput): Promise<RaiseResult> {
    if (sender.kind === 'worker') {
      return { kind: 'refused', reason: WORKER_REFUSAL };
    }
    const session = sender.kind === 'lead' ? sender.session : ALERTS_SENDER;
    if (input.session !== session) {
      return { kind: 'refused', reason: `a notice of ${session} must name ${session} as its session` };
    }
    const connectors = connectorsFor(input.kind, this.deps.notices, Object.keys(this.deps.connectors));
    if (connectors.length === 0) {
      return { kind: 'unrouted' };
    }
    const sessionId = sender.kind === 'lead' ? sender.sessionId : ALERTS_SENDER;
    let queued: RaiseResult;
    try {
      queued = await this.deps.lock.run(async () => {
        const state = await readOutbox(this.deps);
        const now = this.deps.clock.now();
        const built = buildNotice(input, state.nextId, now, this.deps);
        if (built.kind === 'refused') {
          return built;
        }
        await writeOutbox(this.deps, { ...state, nextId: state.nextId + 1, pending: [...state.pending, { notice: built.notice, sessionId, connectors }] });
        return { kind: 'queued' as const, notice: `N${built.notice.id}`, connectors };
      });
    } catch {
      // Fail closed, and say so: a redaction or a check that throws sends nothing, and the lead hears of it.
      queued = { kind: 'refused', reason: `a ${input.kind} notice: its redaction or check failed` };
    }
    if (queued.kind === 'refused') {
      await this.deps.tellLead(`chat notice not sent: ${queued.reason}`);
      return queued;
    }
    await this.flush();
    return queued;
  }

  /** Makes the messages the caps let go, sends each one due, and records what came of each. */
  async flush(): Promise<FlushReport> {
    const due = await this.deps.lock.run(async () => {
      const planned = planOutbox(await readOutbox(this.deps), this.deps.clock.now(), this.deps.caps, this.deps);
      const taken = takeDue(planned, this.deps.clock.now());
      await writeOutbox(this.deps, taken.state);
      return taken.due;
    });
    const results = await Promise.all(due.map(async (delivery) => ({ delivery, result: await this.sendOne(delivery) })));
    return this.deps.lock.run(async () => {
      const state = await readOutbox(this.deps);
      const now = this.deps.clock.now();
      const again: Delivery[] = [];
      const rows: NoticeRow[] = [];
      const lines: string[] = [];
      for (const { delivery, result } of results) {
        if (result.kind === 'sent') {
          rows.push(...delivery.notices.map((ref) => ({ at: new Date(now).toISOString(), session: ref.sessionId, team: ref.team, notice: `N${ref.id}`, kind: ref.kind, ...(ref.task === undefined ? {} : { task: ref.task }), connector: delivery.connector, messages: result.messageIds })));
        } else if (result.kind === 'retry-after' && delivery.tries + 1 < MAX_RETRIES) {
          const seconds = Math.min(Math.max(Math.ceil(result.seconds), 1), MAX_RETRY_SECONDS);
          again.push({ ...delivery, tries: delivery.tries + 1, notBefore: now + seconds * 1000 });
        } else if (result.kind === 'refused' && result.marks && delivery.plain !== true && delivery.body.marks.length > 0) {
          again.push({ ...delivery, body: { text: delivery.body.text, marks: [] }, plain: true, notBefore: now });
        } else if (result.kind === 'unknown') {
          lines.push(`chat connector ${delivery.connector} got no answer for ${noticeIds(delivery)} (${reasonLine(result.reason, this.deps)}); it may have arrived, so it is not sent again`);
        } else {
          const why = result.kind === 'retry-after' ? `still asked to wait after ${MAX_RETRIES} tries` : `${result.kind}: ${reasonLine(result.reason, this.deps)}`;
          lines.push(`chat connector ${delivery.connector} did not take ${noticeIds(delivery)} (${why}); it is not sent again`);
        }
      }
      await writeOutbox(this.deps, { ...state, deliveries: [...state.deliveries, ...again] });
      await appendNoticeRows(this.deps.files, this.deps.dir, rows, now);
      for (const line of lines) {
        await this.deps.tellLead(line);
      }
      const report = { sent: results.filter(({ result }) => result.kind === 'sent').length, waiting: state.pending.length + state.deliveries.length + again.length, reported: lines.length };
      return { report, plainNow: again.some((each) => each.plain === true && each.notBefore <= now) };
    }).then(async ({ report, plainNow }) => {
      if (!plainNow) {
        return report;
      }
      // The plain-text resend goes at once; it is marked plain, so this runs at most once more for it.
      const next = await this.flush();
      return { sent: report.sent + next.sent, waiting: next.waiting, reported: report.reported + next.reported };
    });
  }

  /**
   * One send. A connector missing from the config, one that throws, or a message the check finds unsafe just before it
   * goes (a digest's text is read whole here) is a failed send, reported, never retried.
   */
  private async sendOne(delivery: Delivery): Promise<ChatSend> {
    const port = this.deps.connectors[delivery.connector];
    if (port === undefined) {
      return { kind: 'failed', reason: 'the connector is no longer configured' };
    }
    try {
      const unsafe = unsafeShape(delivery.body.text, this.deps);
      if (unsafe !== undefined) {
        return { kind: 'failed', reason: `held before sending: the message holds ${unsafe}` };
      }
      return await port.send(delivery.body);
    } catch (error) {
      return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) };
    }
  }
}

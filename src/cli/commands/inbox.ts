import { LeadTree } from '../../config/lead-tree.ts';
import type { Roster } from '../../config/roster.ts';
import type { KitConfig } from '../../config/types.ts';
import { formatAddress, type SessionAddress } from '../../core/address.ts';
import { errorMessage } from '../../core/guards.ts';
import { KIT_NAME, type TeamPaths } from '../../core/home.ts';
import { isHostSessionId } from '../../core/host-session.ts';
import { NAME_RULE } from '../../core/ids.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { priorityText } from '../../register/model.ts';
import type { TimeZone } from '../../core/zone.ts';
import { groupIds, parseTo, taskGroupOf, treeLeadsOf, type ToItem } from '../../inbox/groups.ts';
import { formatRead, formatStatus, inboxLineOf, inboxStatus, lineOnClock, postLines, readInbox } from '../../inbox/inbox.ts';
import { lineHash } from '../../inbox/line-hash.ts';
import { boundElsewhereOf, RECEIVER_TABS, tabsOf, type InboxMark } from '../../inbox/marks.ts';
import { reachOf } from '../../inbox/reach.ts';
import { asksNothing } from '../../inbox/asks-nothing.ts';
import { actorsOf, blockerNamedIn } from '../../inbox/blocker-named.ts';
import { routeReminderOf } from '../../inbox/route.ts';
import { WAKE_AT_ONCE, WAKE_NOW, hostLoadLine, wakeByOf, wakeDueClock, wakeRefusal, wakesLine, type ReceiverWake, type WakeSender, type WakeTarget, type WakeWhen } from '../../inbox/wake-now.ts';
import { WakeAsks } from '../../wake/asks.ts';
import { wakeCost } from '../../wake/decide.ts';
import { refuseUnlessPerson, runBy, untoldRefusal } from '../agent-run.ts';
import { noPositionals, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { awayFromTeamrig, awayWakeLine, closedByTeamrig, closedTimedWakeLine, closedWakeLine, wakeClosedSession } from '../closed-wake.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { movedRefusal } from '../moved-guard.ts';
import { wakeHostedSessions } from '../hosted-wake.ts';
import { identityOf, sessionTranscriptsIfKnown } from '../host.ts';
import { callerOf, sessionRef, upcomingInstantOf } from '../inputs.ts';
import { findTeam, openKit, openTeamKit, pastOrPresentIdOf, requireConfig, rosterOf, sessionIdOf, teamZone } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readMeasuredTurns, readTodayWPerPct } from '../stored-week.ts';
import { TreeTasks, type TreeRegister } from '../tree-tasks.ts';
import { loadTree, type KitTree, type TreeTeam } from '../tree.ts';
import { tabBoundInAnotherTeam, type TabBinding } from './tab-session.ts';
import { verifyNoteOf } from './verify-queue.ts';

/** The host's session running the command, as its host tells it, so the reminder hook can follow it; null outside one. */
function hostSessionOf(runtime: CliRuntime): string | null {
  const id = identityOf(runtime).sessionId;
  return id !== undefined && isHostSessionId(id) ? id : null;
}

/** Why a tool call's `inbox read` may not make its tab, the `bound` session, the `area` session: `mark` is the variable that says an agent runs it. */
export function rebindRefusal(bound: string, area: string, mark: string): string {
  return (
    `${KIT_NAME} inbox read --session ${area} would make this tab, the ${bound} session, the ${area} session: a tab keeps the session it was bound to, ` +
    `which the guards read as who runs a command, so a tool call, a script or a hook (${mark} is set) cannot move it. Read ${bound}'s inbox here; ` +
    `to move the tab, the person types /${KIT_NAME} inbox read --session ${area} in it, or ${area} runs in its own tab.`
  );
}

/** Why a tool call's `inbox read` may not bind a tab bound in another team (`bound`) to `target`, this team's session. */
export function teamRebindRefusal(bound: TabBinding, target: string, mark: string): string {
  return (
    `this tab is ${bound.team}'s ${bound.session}: a tab bound in one team binds in no other team from a tool call, a script or a hook ` +
    `(${mark} is set), so it is not made ${target}. Run ${target} in its own tab, or the person types /${KIT_NAME} inbox read in this one.`
  );
}

/**
 * `inbox read`: prints the caller's unread lines, but those the prompt hook showed this Claude Code
 * session, and marks them all read; then, when the caller holds verifying tasks, its verify queue in one line.
 * In any run but the person's own (`runBy`), it refuses to move a tab already bound to another session of the roster,
 * or to bind one bound in another team of the kit home.
 */
export async function read(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const caller = callerOf(args.flags, runtime.env);
  const { team } = await findTeam(runtime);
  const kit = await openKit(runtime, team);
  const config = requireConfig(kit, runtime, 'read');
  const roster = await rosterOf(runtime, kit, config);
  const area = sessionIdOf(roster, caller);
  const hostSession = hostSessionOf(runtime);
  const deps = inboxDepsOf(runtime, kit.paths);
  // Bind once (T3081): the person may move a tab, by /teamrig or in a terminal; a tool call, a script or a hook may not.
  // On a host that tells no agent's run from the person's, the tab stays where it is bound too.
  const by = runBy(runtime);
  if (by.kind !== 'person') {
    const bound = boundElsewhereOf((await deps.marks.read()).marks, hostSession, area, (id) => roster.ids.includes(id));
    if (bound !== undefined) {
      const moving = `${KIT_NAME} inbox read --session ${area} in this tab, the ${bound} session, which it would make the ${area} session,`;
      throw new RefusedError(by.kind === 'agent' ? rebindRefusal(bound, area, by.mark) : untoldRefusal(moving, by.notice));
    }
    // Each team keeps its own marks (T3127): a tab bound in another team binds in none of this one's sessions.
    const elsewhere = hostSession === null ? undefined : await tabBoundInAnotherTeam(runtime, team, kit, roster, hostSession);
    if (elsewhere !== undefined) {
      const moving = `${KIT_NAME} inbox read --session ${area} in this tab, ${elsewhere.team}'s ${elsewhere.session} session, which it would bind to ${team}'s ${area} session,`;
      throw new RefusedError(by.kind === 'agent' ? teamRebindRefusal(elsewhere, `${team}'s ${area}`, by.mark) : untoldRefusal(moving, by.notice));
    }
  }
  const now = new Date(runtime.clock.now());
  const result = await readInbox(deps, { area, hostSession, now });
  const zone = teamZone(config, runtime);
  result.lines.forEach((line) => runtime.out.stdout(lineOnClock(line, zone)));
  runtime.out.stdout(formatRead(result));
  const verify = await verifyNoteOf(runtime, kit.paths, area);
  if (verify !== undefined) {
    runtime.out.stdout(verify);
  }
  return EXIT.ok;
}

/** `inbox status`: unread counts per area, marking nothing. */
export async function status(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const only = args.flags.get('session');
  const ref = only === undefined ? undefined : sessionRef('--session', only);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const roster = await rosterOf(runtime, kit, config);
  const area = ref === undefined ? undefined : pastOrPresentIdOf(roster, ref);
  const statuses = await inboxStatus(inboxDepsOf(runtime, kit.paths), area);
  if (statuses.length === 0) {
    runtime.out.stdout(`INBOX no inbox ${area === undefined ? 'files' : `for ${area}`} in ${kit.paths.inbox}`);
  }
  const zone = teamZone(config, runtime);
  statuses.forEach((item) => runtime.out.stdout(formatStatus(item, zone)));
  return EXIT.ok;
}

/** Where a line goes: the recipient's team, its folder and config, its id, and how the line and the reply name it. */
interface Recipient {
  readonly team: string;
  readonly paths: TeamPaths;
  readonly config: KitConfig;
  readonly id: string;
  /** `<id>` on the sender's own team, `<team>/<id>` on another. */
  readonly label: string;
  /** How the recipient's line names the sender: `<id>` on the sender's own team, `<team>/<id>` on another. */
  readonly sender: string;
  readonly crossing: boolean;
}

/** The sender's own team, as the recipients on it are resolved. */
export interface SenderTeam {
  readonly from: SessionAddress;
  readonly paths: TeamPaths;
  readonly config: KitConfig;
  readonly roster: Roster;
}

function ownTeamRecipient(own: SenderTeam, id: string): Recipient {
  return { team: own.from.team, paths: own.paths, config: own.config, id, label: id, sender: own.from.id, crossing: false };
}

function teamOf(loaded: KitTree, team: string): TreeTeam {
  const target = loaded.teams.get(team);
  if (target === undefined) {
    throw new RefusedError(`no team ${team} with a config in this kit home`);
  }
  return target;
}

/**
 * A session of another team, when it is in the sender's tree (reachOf). A team moved to another machine is refused
 * (T6572): the write guard reads only the sender's own team, and a line posted here is one its sessions never read.
 */
function recipientInTree(runtime: CliRuntime, loaded: KitTree, from: SessionAddress, to: SessionAddress): Recipient {
  const target = teamOf(loaded, to.team);
  const reach = reachOf(loaded.tree, from, to);
  if (!reach.ok) {
    throw new RefusedError(reach.problem);
  }
  const moved = target.config.team?.moved;
  if (moved !== undefined) {
    throw new RefusedError(movedRefusal(to.team, moved, teamZone(target.config, runtime)));
  }
  return {
    team: to.team,
    paths: target.kit.paths,
    config: requireConfig(target.kit, runtime, 'write'),
    id: to.id,
    label: formatAddress(to),
    sender: formatAddress(from),
    crossing: true,
  };
}

/** A session of the sender's tree as `{ team, id }`: the sender's own team takes the own-team form, the sender left out. */
function recipientsAt(runtime: CliRuntime, own: SenderTeam, loaded: KitTree, addresses: readonly SessionAddress[]): Recipient[] {
  return addresses
    .filter((to) => to.team !== own.from.team || to.id !== own.from.id)
    .map((to) => (to.team === own.from.team ? ownTeamRecipient(own, to.id) : recipientInTree(runtime, loaded, own.from, to)));
}

/**
 * The addresses a group of the whole tree reaches here: a team moved to another machine is left out (T6572), so one
 * moved team never stops a line to the rest of the tree, as one naming that team's session is refused.
 */
function notMoved(loaded: KitTree, addresses: readonly SessionAddress[]): SessionAddress[] {
  return addresses.filter((to) => loaded.teams.get(to.team)?.config.team?.moved === undefined);
}

/** The sender's tree of teams, each part read at most once and only when a `--to` item needs it. */
class SenderTreeReads {
  private readonly runtime: CliRuntime;
  private readonly team: string;
  private loaded: Promise<KitTree> | undefined;
  private registers: Promise<TreeRegister[] | undefined> | undefined;

  constructor(runtime: CliRuntime, team: string) {
    this.runtime = runtime;
    this.team = team;
  }

  tree(): Promise<KitTree> {
    this.loaded ??= loadTree(this.runtime);
    return this.loaded;
  }

  /** The working set of every register of the sender's tree, in its walk order; undefined when its parents go round a loop. */
  treeRegisters(): Promise<TreeRegister[] | undefined> {
    this.registers ??= this.tree().then((loaded) => new TreeTasks(this.runtime, loaded).registersFor(this.team));
    return this.registers;
  }
}

function loopRefusal(team: string, what: string): RefusedError {
  return new RefusedError(`the parent teams above ${team} go round a loop, so its tree has no ${what}: teamrig doctor names the loop`);
}

/** `tree:leads`: every team's lead in the sender's tree, root first; refused when the tree has no root. */
function treeLeadRecipients(runtime: CliRuntime, own: SenderTeam, loaded: KitTree): Recipient[] {
  const leads = treeLeadsOf(loaded.tree, own.from.team);
  if (leads === undefined) {
    throw loopRefusal(own.from.team, 'leads to list');
  }
  return recipientsAt(runtime, own, loaded, notMoved(loaded, leads));
}

/**
 * `task:T<n>`: the sessions working the task across the sender's tree ({@link taskGroupOf}), but an owner no longer
 * a session of its team; refused when no register of the tree holds the task, or the tree has no root.
 */
async function taskRecipients(runtime: CliRuntime, own: SenderTeam, reads: SenderTreeReads, id: string): Promise<Recipient[]> {
  const registers = await reads.treeRegisters();
  if (registers === undefined) {
    throw loopRefusal(own.from.team, 'registers to read');
  }
  const group = taskGroupOf(registers.map(({ team, snapshot }) => ({ team, tasks: snapshot.state.tasks })), own.from.team, id);
  if (!group.ok) {
    throw new RefusedError(group.problem);
  }
  const loaded = await reads.tree();
  const current = group.sessions.filter((session) => teamOf(loaded, session.team).config.sessions.includes(session.id));
  return recipientsAt(runtime, own, loaded, notMoved(loaded, current));
}

/** The recipients one `--to` item names: a group of the sender's team or of its tree, or one session of its tree. */
async function recipientsOfItem(runtime: CliRuntime, own: SenderTeam, item: ToItem, reads: SenderTreeReads): Promise<Recipient[]> {
  if (item.kind === 'session') {
    const { team, session } = item.address;
    if (team === undefined || team === own.from.team) {
      return [ownTeamRecipient(own, sessionIdOf(own.roster, session))];
    }
    const loaded = await reads.tree();
    return [recipientInTree(runtime, loaded, own.from, { team, id: sessionIdOf(teamOf(loaded, team).roster, session) })];
  }
  if (item.kind === 'team') {
    const loaded = await reads.tree();
    return recipientsAt(runtime, own, loaded, teamOf(loaded, item.team).config.sessions.map((id) => ({ team: item.team, id })));
  }
  if (item.kind === 'tree-leads') {
    return treeLeadRecipients(runtime, own, await reads.tree());
  }
  if (item.kind === 'task') {
    return taskRecipients(runtime, own, reads, item.id);
  }
  const group = item.kind === 'group' ? { kind: item.kind, leader: sessionIdOf(own.roster, item.leader) } : item;
  const ids = groupIds(own.config, group, own.from.id);
  if (!ids.ok) {
    throw new RefusedError(ids.problem);
  }
  return ids.ids.map((id) => ownTeamRecipient(own, id));
}

/** Every recipient the `--to` items name, each once, in the order first named; refused when none is left. */
async function recipientsOf(runtime: CliRuntime, own: SenderTeam, items: readonly ToItem[], to: string, reads: SenderTreeReads): Promise<Recipient[]> {
  const byLabel = new Map<string, Recipient>();
  for (const item of items) {
    for (const recipient of await recipientsOfItem(runtime, own, item, reads)) {
      if (!byLabel.has(recipient.label)) {
        byLabel.set(recipient.label, recipient);
      }
    }
  }
  if (byLabel.size === 0) {
    throw new RefusedError(`--to ${to} names no session but the sender ${own.from.id}`);
  }
  return [...byLabel.values()];
}

function postedLine(recipients: readonly Recipient[]): string {
  const [only] = recipients;
  if (recipients.length === 1 && only !== undefined) {
    return `POSTED to ${only.label}; ${only.label} is reminded at its next prompt`;
  }
  return `POSTED to ${recipients.length} sessions (${recipients.map((recipient) => recipient.label).join(', ')}); each is reminded at its next prompt`;
}

/** The sender a host scheduled job names (#930): `host:<job>`, the job named as a session is. */
const HOST_SENDER = /^host:[a-z][a-z0-9-]{0,64}$/;

/** Job names a reader could take for a person or a role rather than a host job. */
const HOST_ROLE_WORDS: readonly string[] = ['owner', 'lead'];

/**
 * `inbox add --from host:<job>` (#930): a line from a host scheduled job (cron, launchd, Task Scheduler), which runs as
 * no session of the team, so the line names the job as its sender. It posts to sessions of the team by id or name
 * only, wakes no one (the line waits for the session's next prompt) and takes no `--session`; the line itself meets
 * the inbox's rules as any other, and a `--to` that names no session is refused as `inbox add` refuses it. It is
 * refused in any run a host's agent started or may have (`runBy`), so an agent's tool call cannot post as a job, and
 * for a job named as a role or a session of the team, so the line never reads as that sender's.
 */
async function addFromHost(args: ParsedArgs, runtime: CliRuntime, from: string): Promise<ExitCode> {
  if (!HOST_SENDER.test(from)) {
    throw new UsageError(`--from takes host:<job>, the job ${NAME_RULE}, not "${from}"`);
  }
  refuseUnlessPerson(
    runtime,
    `${KIT_NAME} inbox add --from ${from}`,
    (mark) =>
      `--from ${from} is for a job the host runs on a schedule, so it is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); a session posts as itself without --from`,
  );
  if (args.flags.get('session') !== undefined) {
    throw new UsageError(`--from ${from} is for a job that runs as no session: drop --session, or post as the session without --from`);
  }
  if (args.flags.get('wake') !== undefined || args.flags.get('wake-by') !== undefined) {
    throw new UsageError(`--from ${from} wakes no one: drop --wake and --wake-by, and the line waits for the session's next prompt`);
  }
  const to = requiredFlag(args.flags, 'to');
  const items = parseTo(to);
  if (items === undefined) {
    throw new UsageError(`--to "${to}" is not ${TO_FORMS} (${NAME_RULE})`);
  }
  const text = requiredFlag(args.flags, 'text');
  const { team } = await findTeam(runtime);
  const kit = await openKit(runtime, team);
  const config = requireConfig(kit, runtime, 'write');
  const roster = await rosterOf(runtime, kit, config);
  const job = from.slice('host:'.length);
  if (HOST_ROLE_WORDS.includes(job) || roster.ids.includes(job) || roster.allNames().has(job)) {
    throw new RefusedError(`--from ${from} names a role or a session of team ${team}, so its line would read as theirs: name the job for what it does`);
  }
  const ids: string[] = [];
  for (const item of items) {
    if (item.kind !== 'session' || (item.address.team !== undefined && item.address.team !== team)) {
      throw new RefusedError(`--from ${from} posts to sessions of team ${team} by id or name, one or a comma-separated list, not --to ${to}`);
    }
    const id = sessionIdOf(roster, item.address.session);
    if (!ids.includes(id)) {
      ids.push(id);
    }
  }
  const recipients: Recipient[] = ids.map((id) => ({ team, paths: kit.paths, config, id, label: id, sender: from, crossing: false }));
  const targets = recipients.map((recipient) => ({ inboxes: inboxDepsOf(runtime, recipient.paths).inboxes, to: recipient.id, from }));
  const problem = await postLines(targets, new SecretScanner(config.register.secretPatterns), { text, now: new Date(runtime.clock.now()) });
  if (problem !== undefined) {
    throw new RefusedError(problem);
  }
  runtime.out.stdout(postedLine(recipients));
  return EXIT.ok;
}

/**
 * The route reminders (T783) for the sessions of the sender's team that `--to` names one by one, each once. A group
 * (`all`, `leads`, `group:<leader>`, `team:<team>`, `tree:leads`, `task:T<n>`) is a broadcast, not work handed past a
 * sub-lead, so it gets none.
 */
function routeRemindersOf(own: SenderTeam, items: readonly ToItem[], text: string): string[] {
  const tree = new LeadTree(own.config);
  const reminders = new Set<string>();
  for (const item of items) {
    if (item.kind !== 'session' || (item.address.team !== undefined && item.address.team !== own.from.team)) {
      continue;
    }
    const to = sessionIdOf(own.roster, item.address.session);
    const reminder = routeReminderOf(tree, { from: own.from.id, to, text }, (id) => id, KIT_NAME);
    if (reminder !== undefined) {
      reminders.add(reminder);
    }
  }
  return [...reminders];
}

/** The sender as the `--wake now` / `--wake-by` gate reads it; the teams below its own are read only when a recipient is on another team. */
async function wakeSenderOf(own: SenderTeam, recipients: readonly Recipient[], reads: SenderTreeReads): Promise<WakeSender> {
  const leads = new LeadTree(own.config);
  const below = recipients.some((recipient) => recipient.crossing) ? (await reads.tree()).tree.descendantsOf(own.from.team) : [];
  return { team: own.from.team, id: own.from.id, leader: leads.isLeader(own.from.id), teamLead: leads.lead === own.from.id, below };
}

/**
 * A recipient as the wake gate reads it: whether it leads its team, and whether the sender's team config names it in
 * `roles` (deliveryOwner, securityReviewer hold `<team>/<id>` when the holder sits on a team above).
 */
function wakeTargetOf(own: SenderTeam, recipient: Recipient): WakeTarget {
  const { deliveryOwner, securityReviewer } = own.config.roles;
  const named = recipient.crossing ? formatAddress({ team: recipient.team, id: recipient.id }) : recipient.id;
  return {
    label: recipient.label,
    team: recipient.team,
    teamLead: recipient.config.roles.lead === recipient.id,
    servesSender: [deliveryOwner, securityReviewer].includes(named),
  };
}

/**
 * Posts a wake ask beside each recipient's posted line, so its tab's wake check wakes it, and returns what that
 * prints: a WAKE FAILED line for each ask that could not be posted (its line stays posted), then the WAKES line. A
 * recipient whose team has `wake.enabled` false gets no ask. A `--wake-by` ask carries its time and the hash of the
 * line posted at `now`, so it wakes only while that line is unseen. Each wake's cost runs from the recipient's last
 * write to its latest tabs' transcripts until the wake, as the wake check reckons it. A recipient teamrig closed is
 * never counted in WAKES: its line says REOPENS or CLOSED in its place (#1581); nor is one away, with no running tab
 * that teamrig did not close: its line says AWAY (T6979). A `--wake now` that wakes or reopens more than one session
 * ends with the host's load (T7734), as each of them may queue work on it.
 */
async function postWakes(runtime: CliRuntime, own: SenderTeam, recipients: readonly Recipient[], text: string, now: number, when: WakeWhen): Promise<string[]> {
  const wPerPct = await readTodayWPerPct(runtime, own.paths, own.config, now);
  const sessions = sessionTranscriptsIfKnown(runtime);
  const marksByTeam = new Map<string, Promise<readonly InboxMark[]>>();
  const marksOf = (recipient: Recipient): Promise<readonly InboxMark[]> => {
    const read = marksByTeam.get(recipient.team) ?? inboxDepsOf(runtime, recipient.paths).marks.read().then((log) => log.marks);
    marksByTeam.set(recipient.team, read);
    return read;
  };
  const wakeAt = when.kind === 'by' ? when.at : now;
  const failed: string[] = [];
  const off: string[] = [];
  const wakes: ReceiverWake[] = [];
  const closedLines: string[] = [];
  let reopens = 0;
  for (const recipient of recipients) {
    if (!recipient.config.wake.enabled) {
      off.push(recipient.label);
      continue;
    }
    const by = when.kind === 'by' ? { by: { at: when.at, line: lineHash(inboxLineOf(new Date(now), recipient.sender, text)) } } : {};
    try {
      await new WakeAsks(runtime.files, recipient.paths.wakeAsks).post(recipient.id, { from: recipient.sender, text, at: now, ...by });
    } catch (error) {
      failed.push(`WAKE FAILED for ${recipient.label}: ${errorMessage(error)}; its line is posted`);
      continue;
    }
    // A session teamrig closed has no tab to take the ask: its reopen starts now, or the sender is told why not (#1581).
    const closed = await closedWakeOf(runtime, recipient, when);
    if (closed !== undefined) {
      closedLines.push(closed.line);
      reopens += closed.reopens ? 1 : 0;
      continue;
    }
    failed.push(...(await hostedWakeOf(runtime, recipient, when)));
    const last = await sessions?.lastWriteOf(tabsOf(await marksOf(recipient), recipient.id, RECEIVER_TABS));
    const measured = await readMeasuredTurns(runtime, recipient.paths, recipient.id, recipient.config.sessions, now);
    const cost = wakeCost(last === undefined ? undefined : wakeAt - last, recipient.config.messages.coldAfterMinutes, wPerPct, measured);
    wakes.push({ label: recipient.label, team: recipient.team, batchSeconds: recipient.config.wake.batchSeconds, cost });
  }
  // `--wake now` names the clock time it is due by too, on the sender's team clock, so a late wake shows as late.
  const due = when.kind === 'now' && wakes.length > 0 ? { ...when, due: wakeDueClock(wakes, now, teamZone(own.config, runtime)) } : when;
  const lines = wakes.length === 0 && off.length === 0 ? [...failed, ...closedLines] : [...failed, ...closedLines, wakesLine(wakes, off, due)];
  return when.kind === 'now' && wakes.length + reopens > 1 ? [...lines, ...(await hostLoadLinesOf(runtime, own))] : lines;
}

/** The host's load as {@link hostLoadLine} says it, on the line the sender's team queues in; none when nothing could be read. */
async function hostLoadLinesOf(runtime: CliRuntime, own: SenderTeam): Promise<readonly string[]> {
  // Loaded only for a wake to several sessions: it pulls in the host lock, which no other inbox command needs.
  const { readHostLoad } = await import('../host-load.ts');
  const line = hostLoadLine(await readHostLoad(runtime, own.from.team, own.config));
  return line === undefined ? [] : [line];
}

/**
 * One line from the sender to `to`, a session of its tree, and a wake as `inbox add --wake now` gives it, for a write
 * that tells a session of its own accord (#2994): through the same gate ({@link wakeRefusal}), whose refusal posts the
 * line with no wake and a NOTE saying why, then {@link postWakes}, so a closed session reopens and a team with wakes off
 * is named. A session the write already `told` gets the wake alone. Each line goes to stderr, as the write keeps its
 * one stdout line, and nothing is thrown: the write already landed. True when the session was reached.
 */
export async function tellAndWake(runtime: CliRuntime, own: SenderTeam, to: SessionAddress, text: string, told: boolean): Promise<boolean> {
  const reads = new SenderTreeReads(runtime, own.from.team);
  let recipient: Recipient;
  try {
    recipient = to.team === own.from.team ? ownTeamRecipient(own, to.id) : recipientInTree(runtime, await reads.tree(), own.from, to);
  } catch (error) {
    runtime.out.stderr(`WARN ${formatAddress(to)} was not told: ${errorMessage(error)}`);
    return false;
  }
  const now = runtime.clock.now();
  if (!told) {
    const secrets = new SecretScanner([...own.config.register.secretPatterns, ...(recipient.crossing ? recipient.config.register.secretPatterns : [])]);
    const target = { inboxes: inboxDepsOf(runtime, recipient.paths).inboxes, to: recipient.id, from: recipient.sender };
    const problem = await postLines([target], secrets, { text, now: new Date(now) }).catch((error: unknown) => `the inbox write failed (${errorMessage(error)})`);
    if (problem !== undefined) {
      runtime.out.stderr(`WARN ${recipient.label} was not told: ${problem}`);
      return false;
    }
    runtime.out.stderr(`NOTE ${recipient.label} has an inbox line: ${text}`);
  }
  const refusal = wakeRefusal(await wakeSenderOf(own, [recipient], reads), false, [wakeTargetOf(own, recipient)], WAKE_AT_ONCE);
  if (refusal !== undefined) {
    runtime.out.stderr(`NOTE ${recipient.label} has the line with no wake: ${refusal}`);
    return true;
  }
  for (const line of await postWakes(runtime, own, [recipient], text, now, WAKE_AT_ONCE)) {
    runtime.out.stderr(line);
  }
  return true;
}

/** What a recipient with no running tab gets in place of WAKES: its line, and whether a reopen of it is under way. */
interface ClosedReceiver {
  readonly line: string;
  readonly reopens: boolean;
}

/**
 * The line for a recipient teamrig closed, in place of WAKES (#1581): `--wake now` starts its reopen at once
 * (src/cli/closed-wake.ts), REOPENS or CLOSED with why; `--wake-by` says the line waits for the pass. AWAY for one
 * with no running tab that teamrig did not close. Undefined for a recipient that runs, never started or is hosted,
 * which the WAKES line counts as before.
 */
async function closedWakeOf(runtime: CliRuntime, recipient: Recipient, when: WakeWhen): Promise<ClosedReceiver | undefined> {
  if (!(await closedByTeamrig(runtime, recipient, recipient.id))) {
    // Not closed by teamrig and not running: the idle pass never reopens it, so the sender is told, never WAKES (T6979).
    const idsOf = async (): Promise<readonly string[]> => (await rosterOf(runtime, await openKit(runtime, recipient.team), recipient.config)).ids;
    return (await awayFromTeamrig(runtime, recipient, idsOf, recipient.id)) ? { line: awayWakeLine(recipient.label, recipient.id), reopens: false } : undefined;
  }
  if (when.kind === 'by') {
    return { line: closedTimedWakeLine(recipient.label, recipient.id, when.clock), reopens: false };
  }
  const kit = await openKit(runtime, recipient.team);
  const roster = await rosterOf(runtime, kit, recipient.config);
  const wake = await wakeClosedSession(runtime, recipient, recipient.config, roster, recipient.id);
  const line = closedWakeLine(wake, recipient.label, recipient.id);
  return line === undefined ? undefined : { line, reopens: wake.kind === 'reopening' };
}

/**
 * A `--wake now` recipient in a host with no tab mod, such as Codex CLI, takes its ask now through its host's program
 * (src/cli/hosted-wake.ts), not at the next idle pass; a `--wake-by` ask waits for the pass, as it is not due yet. A
 * WARN line for a wake that failed.
 */
async function hostedWakeOf(runtime: CliRuntime, recipient: Recipient, when: WakeWhen): Promise<readonly string[]> {
  if (when.kind === 'by') {
    return [];
  }
  const kit = await openKit(runtime, recipient.team);
  return wakeHostedSessions(runtime, kit, recipient.config, await rosterOf(runtime, kit, recipient.config), [recipient.id]);
}

/** The wake `--wake now` or `--wake-by <time>` asks; undefined with neither. A `--wake-by` time not after now is refused. */
function wakeWhenOf(wake: string | undefined, wakeBy: string | undefined, now: number, zone: TimeZone): WakeWhen | undefined {
  if (wakeBy === undefined) {
    return wake === undefined ? undefined : WAKE_AT_ONCE;
  }
  const at = upcomingInstantOf('--wake-by', wakeBy, { nowMs: now, zone });
  if (at <= now) {
    throw new UsageError(`--wake-by "${wakeBy}" is past (${zone.shortMinute(new Date(at))}); --wake now wakes each receiver at once`);
  }
  return wakeByOf(at, now, zone);
}

interface BlockerWake {
  readonly when: WakeWhen | undefined;
  readonly note: string | undefined;
  /** The recipients the wake reaches: all of them for a one-recipient line, else those who act on the work now. */
  readonly woken: readonly Recipient[];
}

/** Why `--wake now` (or `--wake-by`) on `woken` would be refused, read as a group wake when `group`; undefined when it may wake them. */
type WakeRefusalOf = (when: WakeWhen, woken: readonly Recipient[], group: boolean) => Promise<string | undefined>;

/**
 * The wake a line sent with neither `--wake now` nor `--wake-by` takes (T4414): `--wake now` when it names an
 * unfinished blocker of the sender's tree ({@link blockerNamedIn}), since a blocker never waits for a prompt; none
 * otherwise. A line naming p0 work posts with no wake (T4329): p0 is worked next, not dropped everything for, so the
 * sender asks for a wake when one is needed. A line to many sessions wakes only those of them who act on the blocker
 * now ({@link actorsOf}, T4431): a blocker named to the whole team must not wake every tab, and none of them when no
 * receiver acts on it. That narrowed wake
 * is a targeted one, so the group gate does not apply to it. Where `--wake now` would be refused (a group from a
 * session that leads no one, another team from a member), the line still posts, with no wake and a note saying why:
 * the sender never asked for one.
 */
async function blockerWakeOf(
  reads: SenderTreeReads,
  team: string,
  text: string,
  recipients: readonly Recipient[],
  group: boolean,
  refusalOf: WakeRefusalOf,
): Promise<BlockerWake> {
  const loaded = await reads.treeRegisters();
  const registers = loaded?.map(({ team: holder, snapshot }) => ({ team: holder, tasks: snapshot.state.tasks }));
  const held = registers === undefined ? undefined : blockerNamedIn(text, registers, team);
  if (registers === undefined || held === undefined) {
    return { when: undefined, note: undefined, woken: [] };
  }
  const work = `${held.task.id} is ${priorityText(held.task.priority)} work`;
  if (recipients.length === 1) {
    const refusal = await refusalOf(WAKE_AT_ONCE, recipients, group);
    return refusal === undefined
      ? { when: WAKE_AT_ONCE, note: `NOTE ${work}, so the line wakes as --wake ${WAKE_NOW}`, woken: recipients }
      : { when: undefined, note: `NOTE ${work}, but the line posts with no wake: ${refusal}`, woken: [] };
  }
  const actors = new Set(actorsOf(held, registers).map((actor) => `${actor.team}/${actor.id}`));
  const woken = recipients.filter((recipient) => actors.has(`${recipient.team}/${recipient.id}`));
  const others = recipients.length - woken.length;
  if (woken.length === 0) {
    return {
      when: undefined,
      note: `NOTE ${work}, but the line wakes no one: none of its ${recipients.length} receivers owns it or holds work it waits on, so each reads it at its next prompt`,
      woken,
    };
  }
  const refusal = await refusalOf(WAKE_AT_ONCE, woken, false);
  const labels = woken.map((recipient) => recipient.label).join(', ');
  const rest = others === 0 ? '' : `; the other ${others} read it at their next prompt`;
  return refusal === undefined
    ? {
        when: WAKE_AT_ONCE,
        note: `NOTE ${work}, so the line wakes as --wake ${WAKE_NOW} only the receivers who act on it now, its owner and the owners of work it waits on: ${labels}${rest}`,
        woken,
      }
    : { when: undefined, note: `NOTE ${work}, but the line posts with no wake: ${refusal}`, woken: [] };
}

/**
 * The note for a `--wake now` line that asks nothing of its receiver ({@link asksNothing}, T2538) and names no
 * unfinished blocker, which posts with no wake: such a line wakes a tab for a turn that does no work. Undefined when
 * the line keeps its wake: it asks something, names a blocker, or the registers that would tell cannot be read.
 */
async function noAskNoteOf(reads: SenderTreeReads, team: string, text: string): Promise<string | undefined> {
  if (!asksNothing(text)) {
    return undefined;
  }
  const loaded = await reads.treeRegisters();
  if (loaded === undefined) {
    return undefined;
  }
  const registers = loaded.map(({ team: holder, snapshot }) => ({ team: holder, tasks: snapshot.state.tasks }));
  if (blockerNamedIn(text, registers, team) !== undefined) {
    return undefined;
  }
  return `NOTE the line says "No reply needed" and asks nothing of its receiver, so it posts with no wake; add an Ask: to wake it`;
}

const TO_FORMS ='a session id or name, <team>/<id>, all, leads, group:<leader>, team:<team>, tree:leads, task:T<n>, or a comma-separated list of them';

/**
 * `inbox add --to <to> --text "<line>" [--wake now]`: appends one dated line to each receiver's inbox, all of them
 * or, when one is refused, none. A bare id or name is on the sender's team; `<team>/<id>` reaches any session of
 * another team of its tree, and that line names the sender `<team>/<id>`. `all`, `leads` and `group:<leader>` are
 * groups of the sender's team, `team:<team>` (every session of a team of its tree), `tree:leads` (every team's lead
 * of its tree) and `task:T<n>` (the owner of that task and of each active task of its tree whose ref is T<n>, T1151)
 * groups of its tree; a group leaves the sender out, and a comma-separated list names each receiver once.
 * A line to a session named on the sender's team that skips a sub-lead below the sender is posted, then a further line
 * tells the sender to route such work via that sub-lead (T783). `--wake now` (T1147) also wakes each receiver idle at
 * its prompt within about 3 minutes (`wake.batchSeconds`), and says what that costs; `--wake-by <time>` (T1148) wakes
 * it at that time instead, and only if it has not seen the line by then. A group is woken only by a leader, another
 * team only by a team lead (a team below its own, any team's lead, a role holder its config names), else nothing is
 * posted. A line with neither flag that names an unfinished blocker wakes as `--wake now` where that gate lets it, and
 * posts with no wake where it does not (T4414, T4329; a p0 named alone wakes no one); a line to many sessions wakes
 * only those of them who act on that blocker now, its owner and the owners of what it waits on (T4431). A `--wake now`
 * line that says "No reply needed" and asks nothing else of its receiver posts with no wake and a note (T2538), unless
 * it names an unfinished blocker.
 */
export async function add(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const host = args.flags.get('from');
  if (host !== undefined) {
    return addFromHost(args, runtime, host);
  }
  const caller = callerOf(args.flags, runtime.env);
  const to = requiredFlag(args.flags, 'to');
  const items = parseTo(to);
  if (items === undefined) {
    throw new UsageError(`--to "${to}" is not ${TO_FORMS} (${NAME_RULE})`);
  }
  const text = requiredFlag(args.flags, 'text');
  const wake = args.flags.get('wake');
  if (wake !== undefined && wake !== WAKE_NOW) {
    throw new UsageError(`--wake takes ${WAKE_NOW}, to wake each receiver as soon as its tab's wake check may, not "${wake}"`);
  }
  const wakeBy = args.flags.get('wake-by');
  if (wake !== undefined && wakeBy !== undefined) {
    throw new UsageError(`--wake ${WAKE_NOW} and --wake-by are one or the other: --wake ${WAKE_NOW} wakes each receiver at once, --wake-by at a time`);
  }
  const { team } = await findTeam(runtime);
  const kit = await openKit(runtime, team);
  const config = requireConfig(kit, runtime, 'write');
  const now = runtime.clock.now();
  const requested = wakeWhenOf(wake, wakeBy, now, teamZone(config, runtime));
  const roster = await rosterOf(runtime, kit, config);
  const own: SenderTeam = { from: { team, id: sessionIdOf(roster, caller) }, paths: kit.paths, config, roster };
  const reads = new SenderTreeReads(runtime, team);
  const noAsk = requested?.kind === 'now' ? await noAskNoteOf(reads, team, text) : undefined;
  const asked = noAsk === undefined ? requested : undefined;
  const recipients = await recipientsOf(runtime, own, items, to, reads);
  const group = items.some((item) => item.kind !== 'session');
  const refusalOf: WakeRefusalOf = async (asked, woken, asGroup) =>
    wakeRefusal(
      await wakeSenderOf(own, woken, reads),
      asGroup,
      woken.map((recipient) => wakeTargetOf(own, recipient)),
      asked,
    );
  if (asked !== undefined) {
    const refusal = await refusalOf(asked, recipients, group);
    if (refusal !== undefined) {
      throw new RefusedError(refusal);
    }
  }
  const { when, note, woken } =
    noAsk !== undefined
      ? { when: undefined, note: noAsk, woken: [] }
      : asked === undefined
        ? await blockerWakeOf(reads, team, text, recipients, group, refusalOf)
        : { when: asked, note: undefined, woken: recipients };
  const secrets = new SecretScanner([
    ...config.register.secretPatterns,
    ...recipients.filter((recipient) => recipient.crossing).flatMap((recipient) => recipient.config.register.secretPatterns),
  ]);
  const targets = recipients.map((recipient) => ({ inboxes: inboxDepsOf(runtime, recipient.paths).inboxes, to: recipient.id, from: recipient.sender }));
  const problem = await postLines(targets, secrets, { text, now: new Date(now) });
  if (problem !== undefined) {
    throw new RefusedError(problem);
  }
  runtime.out.stdout(postedLine(recipients));
  if (note !== undefined) {
    runtime.out.stderr(note);
  }
  if (when !== undefined) {
    for (const line of await postWakes(runtime, own, woken, text.trim(), now, when)) {
      runtime.out.stdout(line);
    }
  }
  for (const reminder of routeRemindersOf(own, items, text)) {
    runtime.out.stdout(reminder);
  }
  return EXIT.ok;
}

import { KIT_NAME } from '../core/home.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { parseObject, toJsonlLine, VERSION_FIELD } from '../core/jsonl.ts';
import type { AdvisorySight, HostAdvisories } from '../issues/advisories.ts';
import type { HostSecretAlerts } from '../issues/secret-alerts.ts';

/**
 * The private security reports read (T7083), kept pure: which open advisories and secret-scanning alerts a read found
 * that no earlier read told, and which repositories newly read blind or failed. `issue watch` runs it on a timer of
 * its own, not with the issue sync: a private report changes no issue or pull request, so the probes never see it.
 * Nothing here holds a report's text: an advisory is told by id, an alert by number and page, as either may describe
 * a hole not yet fixed.
 */

/** The format of the state file this code writes. */
export const SECURITY_READ_FORMAT = 1;

/** Reports a line names; the rest are counted, so neither the line nor the page grows with a flood of reports. */
const NAMED_REPORTS = 10;

/** What the reads of one repository have seen. */
export interface RepoSeen {
  /** Every advisory id ever told, never dropped: one closed and reopened is not told twice. */
  readonly told: readonly string[];
  /** The advisory ids open at the last read: one is read again when a list comes back empty (sightProbe). */
  readonly open: readonly string[];
  /** Every secret-scanning alert number ever told, lowest first, never dropped. */
  readonly alerts: readonly number[];
  /** The reads of this repository that did not read last time and were told so: told once until they read again. */
  readonly quiet: readonly ReadPart[];
}

/** A part of one repository's read. */
export type ReadPart = 'advisories' | 'alerts';

/** The reads' state: when the last one ran, and what each repository's reads have seen. */
export interface SecurityReadState {
  readonly at: number;
  readonly repos: ReadonlyMap<string, RepoSeen>;
}

/** What one repository's read found: its open advisories, the sight of a known one when asked, its open alerts if its tracker keeps them. */
export interface RepoRead {
  readonly repo: string;
  readonly advisories: HostAdvisories;
  readonly sight: AdvisorySight | undefined;
  readonly alerts: HostSecretAlerts | undefined;
}

/** One report no read told before. */
export type NewReport = { readonly kind: 'advisory'; readonly repo: string; readonly id: string; readonly state: string } | { readonly kind: 'alert'; readonly repo: string; readonly number: number; readonly url: string };

/** One part that newly does not read: blind (the token may not see it) or failed, with the adapter's line saying why. */
export interface QuietPart {
  readonly repo: string;
  readonly part: ReadPart;
  readonly kind: 'blind' | 'failed';
  readonly reason: string;
}

/** What a run of reads tells: the new reports, the parts newly quiet, and the state to keep. */
export interface ReportsOutcome {
  readonly news: readonly NewReport[];
  readonly quiet: readonly QuietPart[];
  readonly next: SecurityReadState;
}

/**
 * The advisory id to read alone after `advisories`, or undefined. GitHub lists only the advisories a token may see,
 * with no refusal, so a token that lost its read lists none: when the last read held open ones and this one lists
 * none, reading one of them tells a token gone blind (not there) from reports that were closed or published.
 */
export function sightProbe(seen: RepoSeen | undefined, advisories: HostAdvisories): string | undefined {
  return advisories.kind === 'read' && advisories.advisories.length === 0 ? seen?.open[0] : undefined;
}

/** Whether a read with the reads' state `state` is due at `now`, every `minutes` (0: never); a time ahead of now is due. */
export function securityReadDue(state: SecurityReadState | undefined, now: number, minutes: number): boolean {
  if (minutes <= 0) {
    return false;
  }
  return state === undefined || now < state.at || now - state.at >= minutes * 60_000;
}

/** The outcome of `reads` against `before`, at `now`. A repository not read this run keeps what it had seen. */
export function reportsOutcome(before: SecurityReadState | undefined, reads: readonly RepoRead[], now: number): ReportsOutcome {
  const repos = new Map(before?.repos ?? []);
  const news: NewReport[] = [];
  const quiet: QuietPart[] = [];
  for (const read of reads) {
    const seen = repos.get(read.repo) ?? { told: [], open: [], alerts: [], quiet: [] };
    const advisories = advisoriesPart(read, seen);
    const alerts = alertsPart(read, seen);
    news.push(...advisories.news, ...alerts.news);
    const nowQuiet = [advisories.quiet, alerts.quiet].filter((part): part is Omit<QuietPart, 'repo'> => part !== undefined);
    quiet.push(...nowQuiet.filter((part) => !seen.quiet.includes(part.part)).map((part) => ({ repo: read.repo, ...part })));
    repos.set(read.repo, { told: advisories.told, open: advisories.open, alerts: alerts.told, quiet: nowQuiet.map((part) => part.part) });
  }
  return { news, quiet, next: { at: now, repos } };
}

interface PartOutcome<T> {
  readonly news: readonly NewReport[];
  readonly quiet: Omit<QuietPart, 'repo'> | undefined;
  readonly told: readonly T[];
}

function advisoriesPart(read: RepoRead, seen: RepoSeen): PartOutcome<string> & { readonly open: readonly string[] } {
  const { advisories, sight } = read;
  if (advisories.kind === 'failed') {
    return { news: [], quiet: { part: 'advisories', kind: 'failed', reason: advisories.reason }, told: seen.told, open: seen.open };
  }
  if (sight?.kind === 'hidden') {
    // Keeps the open ids, so the next read probes the same one again until the token sees it.
    const reason = `an open advisory the last read listed no longer reads for the token: it lost Repository security advisories read, or the advisory was deleted`;
    return { news: [], quiet: { part: 'advisories', kind: 'blind', reason }, told: seen.told, open: seen.open };
  }
  if (sight?.kind === 'failed') {
    return { news: [], quiet: { part: 'advisories', kind: 'failed', reason: sight.reason }, told: seen.told, open: seen.open };
  }
  const fresh = advisories.advisories.filter((advisory) => !seen.told.includes(advisory.id));
  // Until a repository's first advisory is recorded, no read can tell which reports are new, so it tells only those
  // still in triage, unanswered: a draft was opened or accepted by a maintainer, and a team's backlog of them would
  // page the owner as if all came in at once.
  const baseline = seen.told.length === 0;
  const told = baseline ? fresh.filter((advisory) => advisory.state === 'triage') : fresh;
  return {
    news: told.map((advisory) => ({ kind: 'advisory', repo: read.repo, id: advisory.id, state: advisory.state })),
    quiet: undefined,
    told: [...seen.told, ...fresh.map((advisory) => advisory.id)],
    open: advisories.advisories.map((advisory) => advisory.id),
  };
}

function alertsPart(read: RepoRead, seen: RepoSeen): PartOutcome<number> {
  const { alerts } = read;
  if (alerts === undefined) {
    return { news: [], quiet: undefined, told: seen.alerts };
  }
  if (alerts.kind !== 'read') {
    return { news: [], quiet: { part: 'alerts', kind: alerts.kind, reason: alerts.reason }, told: seen.alerts };
  }
  const fresh = alerts.alerts.filter((alert) => !seen.alerts.includes(alert.number));
  return {
    news: fresh.map((alert) => ({ kind: 'alert', repo: read.repo, number: alert.number, url: alert.url })),
    quiet: undefined,
    told: [...seen.alerts, ...fresh.map((alert) => alert.number)].sort((a, b) => a - b),
  };
}

/** A report as a line names it: the advisory by id and repository, the alert by number, repository and page. */
function reportRef(report: NewReport): string {
  return report.kind === 'advisory' ? `${report.id} of ${report.repo} (${report.state})` : `secret-scanning alert #${String(report.number)} of ${report.repo} (${report.url})`;
}

function reportRefs(news: readonly NewReport[]): string {
  const named = news.slice(0, NAMED_REPORTS).map(reportRef);
  const more = news.length - named.length;
  return `${named.join(', ')}${more > 0 ? `, and ${String(more)} more` : ''}`;
}

/** The security reviewer's line for a run's new reports: which, and what to do first; never a report's text. */
export function reportsLine(news: readonly NewReport[]): string {
  return `${String(news.length)} new private security report(s) on GitHub: ${reportRefs(news)}; read each on GitHub now and add a task for each real one`;
}

/** The owner's page for a run's new reports: how many, which, who has them and when. */
export function reportsPageText(news: readonly NewReport[], team: string, reviewer: string, clock: string): string {
  return `${KIT_NAME}: ${String(news.length)} new private security report(s) on GitHub, told to ${team}/${reviewer} at ${clock}: ${reportRefs(news)}`;
}

/** The lead's line for a part newly quiet: which read, of which repository, and the adapter's why and fix. */
export function quietLine(part: QuietPart): string {
  const what = part.part === 'advisories' ? 'private security advisories' : 'secret-scanning alerts';
  const verb = part.kind === 'blind' ? `are hidden from ${KIT_NAME}` : 'could not be read';
  return `The ${what} of ${part.repo} ${verb}, so a new private report there is not told until they read again: ${part.reason}`;
}

/** The state in a file's text; undefined for no file, a damaged one, or another format. */
export function parseSecurityReadState(text: string): SecurityReadState | undefined {
  const record = parseObject(text.trim());
  if (record === undefined || record[VERSION_FIELD] !== SECURITY_READ_FORMAT) {
    return undefined;
  }
  const { at, repos } = record;
  if (typeof at !== 'number' || !Number.isFinite(at) || !isRecord(repos)) {
    return undefined;
  }
  const parsed = new Map<string, RepoSeen>();
  for (const [repo, value] of Object.entries(repos)) {
    const seen = parseSeen(value);
    if (seen === undefined) {
      return undefined;
    }
    parsed.set(repo, seen);
  }
  return { at, repos: parsed };
}

export function formatSecurityReadState(state: SecurityReadState): string {
  const repos: JsonRecord = Object.fromEntries(
    [...state.repos].map(([repo, seen]) => [repo, { told: [...seen.told], open: [...seen.open], alerts: [...seen.alerts], quiet: [...seen.quiet] }]),
  );
  return toJsonlLine({ [VERSION_FIELD]: SECURITY_READ_FORMAT, at: state.at, repos });
}

function parseSeen(value: unknown): RepoSeen | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const told = strings(value['told']);
  const open = strings(value['open']);
  const alerts = numbers(value['alerts']);
  const quiet = strings(value['quiet'])?.filter(isReadPart);
  return told === undefined || open === undefined || alerts === undefined || quiet === undefined ? undefined : { told, open, alerts, quiet };
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value.filter((item): item is string => typeof item === 'string') : undefined;
}

function numbers(value: unknown): number[] | undefined {
  return Array.isArray(value) && value.every((item) => Number.isSafeInteger(item)) ? value.filter((item): item is number => typeof item === 'number') : undefined;
}

function isReadPart(value: string): value is ReadPart {
  return value === 'advisories' || value === 'alerts';
}

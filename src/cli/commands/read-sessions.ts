import { basename } from 'node:path';
import { describeLaunch, launchOf } from '../../config/launch.ts';
import { DEFAULT_HOST } from '../../composition/adapters.ts';
import { hostNameIfKnown, leadLaunchOf } from '../host.ts';
import { LeadTree } from '../../config/lead-tree.ts';
import { Roster } from '../../config/roster.ts';
import type { TeamTree } from '../../config/tree.ts';
import { PlainLogFile } from '../../core/log-file.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { HiringLog } from '../../hiring/log.ts';
import { accountKeyOf } from '../../budget/account-key.ts';
import { parseTeamWeek } from '../../budget/team-week-summary.ts';
import { activeHires, rehiredFrom, retiredSessions } from '../../hiring/record.ts';
import { lineHash } from '../../inbox/line-hash.ts';
import { indexMarks } from '../../inbox/marks.ts';
import { InboxDir, JsonlMarkLog } from '../../inbox/store.ts';
import { unreadOf } from '../../inbox/unread.ts';
import { sessionsBody, type MemberInput, type ServedHost, type SessionPlace, type ServedWeek, type TeamFailure, type TeamInput, type TeamReach } from '../../interface/index.ts';
import { JsonlRenameLog } from '../../names/log.ts';
import { rolesHeldBy } from '../../permissions/service-roles.ts';
import { SessionRecordStore, type SessionRecord } from '../../sessions/record.ts';
import { githubWatcher } from '../../sync/watcher.ts';
import { TabNeedStore } from '../../tabs/need.ts';
import type { CliRuntime } from '../runtime.ts';
import { teamsFolderOf, type KitTree, type TreeTeam } from '../tree.ts';
import { markedSessionOf } from './hook-input.ts';
import { servedPathOf, skippedOf, stampsOf, type DocumentSource, type ReadScope } from './read-source.ts';

/**
 * The host a session runs in, from its record of its last start (T5061): a record naming none, and a session never
 * started, are the default host's. Named as its launcher names it, else by its id for a host teamrig does not ship.
 */
export function servedHostOf(runtime: CliRuntime, record: SessionRecord | undefined): ServedHost {
  const id = record?.host ?? DEFAULT_HOST;
  const shipped = runtime.shippedHosts[id];
  const name = shipped === undefined ? undefined : hostNameIfKnown({ ...runtime, host: shipped.ports });
  return { id, name: name ?? id };
}

/** The loaded teams of the tree `own` is in, the root first, then each team's children by id, depth first. */
export function treeTeamsOf(loaded: KitTree, own: string): TreeTeam[] {
  const teams: TreeTeam[] = [];
  for (const { team } of loaded.tree.walk(loaded.tree.rootOf(own) ?? own)) {
    const found = loaded.teams.get(team);
    if (found !== undefined) {
      teams.push(found);
    }
  }
  return teams;
}

/**
 * The session a host's conversation runs in: the one its newest read mark names, as the write gate and the hooks take
 * a tab's session (`markedSessionOf`), else the one whose record of its last start names it. A tab bound at a prompt,
 * by its title or its first `inbox read`, has a mark and no start record (T7715). Null when neither names it. The id
 * is a label, as `--session` is: it proves nothing about who asks.
 */
export async function selfOf(runtime: CliRuntime, loaded: KitTree, own: string, conversation: string): Promise<SessionPlace | null> {
  const teams = treeTeamsOf(loaded, own);
  return (await markedPlaceOf(runtime, teams, own, conversation)) ?? (await startedPlaceOf(runtime, teams, conversation));
}

/** The session a mark ties the conversation to: the caller's own team first, as the write gate looks, then the tree's order. */
async function markedPlaceOf(runtime: CliRuntime, teams: readonly TreeTeam[], own: string, conversation: string): Promise<SessionPlace | undefined> {
  const ownFirst = [...teams.filter(({ kit }) => kit.paths.team === own), ...teams.filter(({ kit }) => kit.paths.team !== own)];
  for (const { kit, roster } of ownFirst) {
    const session = await markedSessionOf(runtime, kit, roster, conversation);
    if (session !== undefined) {
      return { team: kit.paths.team, session };
    }
  }
  return undefined;
}

/** The session whose last start names the conversation: the newest such start when two do (one resumed under another session). */
async function startedPlaceOf(runtime: CliRuntime, teams: readonly TreeTeam[], conversation: string): Promise<SessionPlace | null> {
  let newest: { readonly place: SessionPlace; readonly at: number } | undefined;
  for (const { kit, config } of teams) {
    const records = await new SessionRecordStore(runtime.files, kit.paths).readEach(config.sessions);
    for (const [session, record] of records) {
      const at = record?.hostSession === conversation ? Date.parse(record.at) : undefined;
      if (at !== undefined && (newest === undefined || at > newest.at)) {
        newest = { place: { team: kit.paths.team, session }, at };
      }
    }
  }
  return newest?.place ?? null;
}

/** The files one team's sessions are read from, apart from its config: each one's stamp is part of the revision. */
function teamFilesOf(runtime: CliRuntime, { kit, config }: TreeTeam): string[] {
  const inboxes = new InboxDir(runtime.files, kit.paths.inbox);
  const tabs = new TabNeedStore(runtime.files, kit.paths);
  const records = new SessionRecordStore(runtime.files, kit.paths);
  return [
    kit.paths.renames,
    kit.paths.hires,
    kit.paths.inboxMarks,
    kit.paths.teamWeek,
    ...config.sessions.flatMap((id) => [inboxes.pathOf(id), tabs.pathOf(id), records.pathOf(id)]),
  ];
}

/** A team's week file as the document serves it: null when it is missing, damaged or in a format this teamrig cannot read. */
export function servedWeekOf(text: string | undefined): ServedWeek | null {
  const week = text === undefined ? undefined : parseTeamWeek(text);
  if (week === undefined) {
    return null;
  }
  const iso = (at: number): string => new Date(at).toISOString();
  return {
    usedPct: week.usedPct,
    plannedPct: week.plannedPct,
    accountUsedPct: week.accountUsedPct,
    resetsAt: iso(week.resetsAt),
    start: week.start === undefined ? null : iso(week.start),
    at: iso(week.at),
    account: week.account === undefined ? null : accountKeyOf(week.account),
  };
}

interface TeamRead {
  readonly input: TeamInput;
  readonly problems: readonly string[];
}

/** Where `team` stands to the caller's `own`: only its own team's and the ones above it serve their words. */
function reachOf(tree: TeamTree, own: string, team: string): TeamReach {
  if (team === own) {
    return 'own';
  }
  return tree.ancestorsOf(own).includes(team) ? 'above' : 'other';
}

/**
 * A leader as the document serves one: an id, or none. A config that names no `roles.lead` is still served, and its
 * lead tree then answers the empty id for every session's leader; the contract's leader is a session's id or null.
 */
function namedLeader(leader: string | undefined): string | undefined {
  return leader === '' ? undefined : leader;
}

/** One team's sessions as its files hold them now, and the lines of its logs that could not be read. */
async function teamInputOf(runtime: CliRuntime, tree: TeamTree, own: string, { kit, config }: TreeTeam): Promise<TeamRead> {
  const { files } = runtime;
  const team = kit.paths.team;
  const { renames } = await new JsonlRenameLog(files, kit.paths.renames).read();
  const hiring = await new HiringLog(files, kit.paths.hires).read();
  const retired = retiredSessions(hiring.records).filter((retire) => !config.sessions.includes(retire.session));
  // A retired session is on no roster; one built over its id too gives it the name it left with.
  const roster = new Roster({ ...config, sessions: [...config.sessions, ...retired.map((retire) => retire.session)] }, team, renames);
  const leads = new LeadTree(config);
  const hires = new Map(activeHires(hiring.records).map((hire) => [hire.session, hire]));
  const markLog = await new JsonlMarkLog(new PlainLogFile(files, kit.paths.inboxMarks)).read();
  const marks = indexMarks(markLog.marks).byArea;
  const inboxes = new InboxDir(files, kit.paths.inbox);
  const tabs = new TabNeedStore(files, kit.paths);
  const records = await new SessionRecordStore(files, kit.paths).readEach(config.sessions);
  const members: MemberInput[] = [];
  // Resolved as the session starts: the lead's unset keys show the host's lead default, so a reader hard-codes none.
  const leadDefault = leadLaunchOf(runtime);
  // Served resolved, so a reader never repeats githubWatcher's fallbacks; a team reading no repository has no watcher.
  const watcher = config.github.repos.length === 0 ? undefined : githubWatcher(config);
  for (const id of config.sessions) {
    const mark = marks.get(id);
    const launch = launchOf(config, id, leadDefault);
    members.push({
      id,
      name: roster.nameOf(id) ?? id,
      formerNames: roster.formerNamesOf(id),
      roles: roster.rolesOf(id),
      serviceRoles: rolesHeldBy(config.serviceRoles, id),
      githubWatcher: watcher === id,
      leader: namedLeader(leads.leaderOf(id)) ?? null,
      ledBy: leads.chainOf(id).filter((leader) => namedLeader(leader) !== undefined),
      leads: leads.membersOf(id).length,
      launch: { model: launch.model ?? null, effort: launch.effort ?? null, text: describeLaunch(launch) },
      hire: hires.get(id) ?? null,
      rehiredFrom: rehiredFrom(hiring.records, id) ?? null,
      unread: mark === undefined ? null : unreadOf(id, (await inboxes.lines(id)) ?? [], mark, lineHash).lines.length,
      tab: (await tabs.read(id)) ?? null,
      host: servedHostOf(runtime, records.get(id)),
      conversation: records.get(id)?.hostSession ?? null,
    });
  }
  const input: TeamInput = {
    id: team,
    parent: tree.node(team)?.parent ?? null,
    reach: reachOf(tree, own, team),
    members,
    retired: retired.map((retire) => ({
      id: retire.session,
      name: roster.nameOf(retire.session) ?? retire.session,
      formerNames: roster.formerNamesOf(retire.session),
      retire,
    })),
    week: servedWeekOf(await files.read(kit.paths.teamWeek)),
  };
  const skipped = hiring.skipped > 0 ? [`${servedPathOf(kit.paths, kit.paths.hires)}: ${hiring.skipped} damaged or newer line(s) left out`] : [];
  return { input, problems: [...skippedOf(kit.paths, kit.paths.inboxMarks, markLog), ...skipped] };
}

/**
 * The team folders whose config cannot be read. A folder with no config is no team, and is not one of them. The
 * reason is the same text for each: why the file did not parse is the parser's message, which quotes the file.
 */
function failuresOf(loaded: KitTree): TeamFailure[] {
  return [...loaded.leftOut].flatMap(([team, load]) =>
    load.status === 'unreadable' ? [{ team, reason: `${team}/${basename(load.path)} cannot be read as a team config` }] : [],
  );
}

/**
 * `sessions`: every session of the tree the caller's team is in, as `teamrig who` and `teamrig team tree` show them
 * to any session, so `--team` changes nothing here. It reads every team's config, renames, hire log, read marks and
 * each session's inbox, tab file and start record; no process is listed. A team folder whose config cannot be read
 * has no known parent, so each one of the kit home is a `failures` row, whichever tree it belonged to. A text is cut
 * by any tree team's secret shapes, so what one team would cut is cut whoever asks. A team beside or below the
 * caller's is served without its own words, and only the caller's own team with its conversation ids (`TeamReach`).
 */
export function sessionsSource(scope: ReadScope): DocumentSource {
  const { runtime, own } = scope;
  return {
    async parts() {
      const loaded = await scope.tree();
      const configs = [...[...loaded.teams.values()].map(({ kit }) => kit.load.path), ...[...loaded.leftOut.values()].map((load) => load.path)];
      const files = treeTeamsOf(loaded, own).flatMap((team) => teamFilesOf(runtime, team));
      return {
        document: 'sessions',
        args: [
          ['team', own],
          ['conversation', scope.conversation],
        ],
        // A team folder added or removed moves no file the tree read: the folder's own listing tells.
        stamps: [(await runtime.files.list(teamsFolderOf(runtime))).join(','), ...(await stampsOf(runtime, [...configs, ...files]))],
      };
    },
    async build() {
      const loaded = await scope.tree();
      const teams = treeTeamsOf(loaded, own);
      const inputs: TeamInput[] = [];
      const problems: string[] = [];
      for (const team of teams) {
        const read = await teamInputOf(runtime, loaded.tree, own, team);
        inputs.push(read.input);
        problems.push(...read.problems);
      }
      const failures = failuresOf(loaded);
      const broken = loaded.tree.problemsOf(own).length;
      const body = sessionsBody({
        self: scope.self,
        teams: inputs,
        failures,
        shapes: new SecretScanner(teams.flatMap(({ config }) => config.register.secretPatterns)),
      });
      return {
        body,
        problems: [
          ...failures.map((failure) => failure.reason),
          ...problems,
          ...(broken > 0 ? [`the tree has ${broken} problem(s); run: teamrig doctor`] : []),
        ],
      };
    },
  };
}

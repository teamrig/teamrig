import type { ConfigIssue } from '../config/reader.ts';
import { roleHolderOf } from '../config/roster.ts';
import { ENV, KIT_NAME } from '../core/home.ts';
import type { RecallHit } from '../recall/recall-index.ts';
import { UsageError } from './args.ts';
import { sessionRef } from './inputs.ts';
import { sessionIdOf, type KitReader } from './kit.ts';
import { RefusedError } from './runtime.ts';
import { loadTree, type KitTree } from './tree.ts';

/** The tasks a read of the register holds; `retired` is null when that is every task it ever held. */
interface HeldTasks {
  readonly state: { readonly tasks: Pick<ReadonlyMap<string, unknown>, 'has'> };
  readonly retired: object | null;
}

/** The team whose index is asked: the caller's own, never another one. `register` is its register's read side. */
export interface RecallTeam {
  readonly team: string;
  readonly register: { snapshot(): Promise<HeldTasks>; history(): Promise<HeldTasks> };
}

/** The hits a session may see, and how many were left out because their source can no longer be read. */
export interface ReadableHits {
  readonly hits: readonly RecallHit[];
  readonly leftOut: number;
}

/** What a session that may use recall gets with it. */
export interface RecallAccess {
  /** The caller's id. */
  readonly session: string;
  /** Drops each hit whose source cannot be read now; call it on the few hits about to be shown, as it opens each file. */
  readable(hits: readonly RecallHit[]): Promise<ReadableHits>;
}

const REVIEWER_KEY = 'roles.securityReviewer';

/**
 * Who may use the recall index, for asking it and for building it alike, and which hits they may see (#3903): the one
 * place these rules stand, so every way into recall calls it before it opens the index.
 *
 * The caller names itself by `flag` (`--session`) or the session variable; with neither it is a usage error. A session
 * that reviews security, for this team or for one below it, is refused, and so is a caller of whom either name is such
 * a session: naming another one opens nothing. When a config that says who reviews cannot be read, all are refused.
 *
 * A session's id says who it is only within its own team, so a caller whose team variable names another team than
 * `team` is refused too; with no team variable, `team` stands.
 */
export async function recallAccessOf(runtime: KitReader, { team, register }: RecallTeam, flag: string | undefined): Promise<RecallAccess> {
  const variable = runtime.env[ENV.session]?.trim();
  const named = [
    ...(flag === undefined ? [] : [sessionRef('--session', flag)]),
    ...(variable === undefined || variable === '' ? [] : [sessionRef(`$${ENV.session}`, variable)]),
  ];
  if (named.length === 0) {
    throw new UsageError(`--session (or $${ENV.session}) is required`);
  }
  const callersTeam = runtime.env[ENV.team]?.trim();
  if (callersTeam !== undefined && callersTeam !== '' && callersTeam !== team) {
    throw new RefusedError(`recall answers for the caller's own team only: $${ENV.team} names ${callersTeam}, not ${team}`);
  }
  const loaded = await loadTree(runtime);
  const own = loaded.teams.get(team);
  if (own === undefined) {
    throw new RefusedError(`team ${team} has no config that reads, so recall cannot tell who may use it`);
  }
  const ids = named.map((name) => sessionIdOf(own.roster, name));
  const reviewers = reviewersOn(loaded, team);
  const reviewer = ids.find((id) => reviewers.has(id));
  if (reviewer !== undefined) {
    throw new RefusedError(`${reviewer} reviews security (${REVIEWER_KEY}), and a session that does gets nothing from recall: it reads each source itself`);
  }
  const [session = ''] = ids;
  return { session, readable: (hits) => readableHits(runtime, register, hits) };
}

/** The sessions of `team` that review security for it or for a team below it; refused when a config leaves that unknown. */
function reviewersOn({ tree, teams, leftOut }: KitTree, team: string): ReadonlySet<string> {
  // A config that does not read hides its parent too, so it may be a team below this one.
  const [torn] = [...leftOut].filter(([, load]) => load.status === 'unreadable');
  if (torn !== undefined) {
    throw unknownReviewer(torn[0]);
  }
  const reviewers = new Set<string>();
  for (const holder of [team, ...tree.descendantsOf(team)]) {
    const node = teams.get(holder);
    if (node === undefined) {
      continue;
    }
    const { load } = node.kit;
    if (load.status === 'loaded' && [...load.issues, ...load.warnings].some(hidesReviewer)) {
      throw unknownReviewer(holder);
    }
    const reviewer = roleHolderOf(node.config.roles, 'securityReviewer', holder);
    if (reviewer?.team === team) {
      reviewers.add(reviewer.id);
    }
  }
  return reviewers;
}

/** True for a problem that may have dropped the reviewer the config names. */
function hidesReviewer({ path }: ConfigIssue): boolean {
  return path === REVIEWER_KEY || path === 'roles';
}

function unknownReviewer(team: string): RefusedError {
  return new RefusedError(`the config of team ${team} does not say clearly who reviews security (${REVIEWER_KEY}), so recall is closed until it does; run there: ${KIT_NAME} config validate`);
}

async function readableHits({ files }: KitReader, register: RecallTeam['register'], hits: readonly RecallHit[]): Promise<ReadableHits> {
  const held = await heldTasks(register, hits.filter((hit) => hit.source === 'task').map((hit) => hit.path));
  const shown: RecallHit[] = [];
  for (const hit of hits) {
    const readable = hit.source === 'task' ? held.has(hit.path) : await succeeds(async () => (await files.readHead(hit.path, 1)) !== undefined);
    if (readable) {
      shown.push(hit);
    }
  }
  return { hits: shown, leftOut: hits.length - shown.length };
}

/**
 * Which of `ids` the register still holds. The working set answers for a task active or finished recently; only for an
 * id it lacks is the whole history read, once, as its cost grows with every task the team ever wrote.
 */
async function heldTasks(register: RecallTeam['register'], ids: readonly string[]): Promise<ReadonlySet<string>> {
  const held = new Set<string>();
  const readFrom = (read: () => Promise<HeldTasks>): Promise<boolean> =>
    succeeds(async () => {
      const { state, retired } = await read();
      ids.filter((id) => state.tasks.has(id)).forEach((id) => held.add(id));
      return retired === null;
    });
  if (ids.length > 0 && !(await readFrom(() => register.snapshot())) && ids.some((id) => !held.has(id))) {
    await readFrom(() => register.history());
  }
  return held;
}

/** The answer of `look`, and false when it throws: a source that fails to open is one that cannot be read. */
async function succeeds(look: () => Promise<boolean>): Promise<boolean> {
  try {
    return await look();
  } catch {
    return false;
  }
}

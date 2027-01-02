import { basename } from 'node:path';
import { caseFileId } from "../cases/store.js";
import { LeadTree } from "../config/lead-tree.js";
import { roleHolderOf } from "../config/roster.js";
import { ENV, KIT_NAME } from "../core/home.js";
import { fileState, taskState } from "../recall/sources.js";
import { isLocalRef, taskIdsIn } from "../register/model.js";
import { UsageError } from "./args.js";
import { sessionRef } from "./inputs.js";
import { sessionIdOf } from "./kit.js";
import { RefusedError } from "./runtime.js";
import { loadTree } from "./tree.js";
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
 *
 * A hit about a task kept off the tracker (`isLocalRef`) is for the sessions that may lift that mark: the task's owner
 * and the leaders above it, and only the lead once the owner left the team. A caller with two names must be such a
 * session by both. This limits what recall brings up by itself and is no access control: `teamrig show` gives such a
 * task to any session of the team.
 *
 * A hit is shown only while its source is as the index took it in, so no text is recalled that its source no longer
 * holds. A task counts as changed after any event on it, a new status too, as its time of change is all that moves
 * when its note is put in other words of the same length.
 */
export async function recallAccessOf(runtime, { team, register, cases }, flag) {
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
    const leads = new LeadTree(own.config);
    const maySee = ({ owner, ref }) => !isLocalRef(ref) || ids.every((id) => id === owner || id === leads.lead || leads.leads(id, owner));
    return { session, readable: (hits, most) => readableHits(runtime, { register, cases, maySee }, hits, most) };
}
/** The sessions of `team` that review security for it or for a team below it; refused when a config leaves that unknown. */
function reviewersOn({ tree, teams, leftOut }, team) {
    // A config that does not read hides its parent too, so it may be a team below this one.
    const [torn] = [...leftOut].filter(([, load]) => load.status === 'unreadable');
    if (torn !== undefined) {
        throw unknownReviewer(torn[0]);
    }
    const reviewers = new Set();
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
function hidesReviewer({ path }) {
    return path === REVIEWER_KEY || path === 'roles';
}
function unknownReviewer(team) {
    return new RefusedError(`the config of team ${team} does not say clearly who reviews security (${REVIEWER_KEY}), so recall is closed until it does; run there: ${KIT_NAME} config validate`);
}
/** The first `most` hits whose every task the register gives and `maySee` allows, and whose source is as the index took it in. */
async function readableHits({ files }, { register, cases, maySee }, hits, most) {
    const taskOf = taskReader(register);
    const maySeeAll = async (ids) => {
        for (const id of ids) {
            const task = await taskOf(id);
            if (task === undefined || !maySee(task)) {
                return false;
            }
        }
        return true;
    };
    const shown = [];
    let leftOut = 0;
    for (const hit of hits) {
        if (shown.length >= most) {
            break;
        }
        const tasks = await tasksOf(cases, hit);
        if (tasks !== undefined && (await maySeeAll(tasks)) && (await succeeds(async () => isAsIndexed(hit, await stateNow(files, taskOf, hit))))) {
            shown.push(hit);
        }
        else {
            leftOut += 1;
        }
    }
    return { hits: shown, leftOut };
}
/** The state of a hit's source now, read as a build reads it; undefined for one that is gone or does not open. */
async function stateNow(files, taskOf, { source, path }) {
    if (source === 'task') {
        const task = await taskOf(path);
        return task === undefined ? undefined : taskState(task);
    }
    return (await files.readHead(path, 1)) === undefined ? undefined : fileState(files, path);
}
function isAsIndexed({ indexed }, now) {
    return now !== undefined && now.size === indexed.size && now.changedAt === indexed.changedAt;
}
/**
 * The tasks a hit is about, or undefined when that cannot be told: a task's own id, and for a case record those it
 * names, and those the newer record it is shown with names, as that one's path holds words of its title. A memory file
 * or a skill names no task in a field, so it is about none.
 */
async function tasksOf(cases, { source, path, supersededBy }) {
    switch (source) {
        case 'task':
            return [path];
        case 'case': {
            const named = [];
            for (const record of [path, ...(supersededBy === undefined ? [] : [supersededBy])]) {
                const tasks = await tasksNamedIn(cases, record);
                if (tasks === undefined) {
                    return undefined;
                }
                named.push(...tasks);
            }
            return named;
        }
        case 'memory':
        case 'skill':
            return [];
    }
}
/**
 * The tasks the record at `path` names now, in its `tasks`, its title or its text; undefined when it does not read. It
 * is read when the question is asked, as a copy in the index would be out of date once the record changes.
 */
async function tasksNamedIn(cases, path) {
    const id = caseFileId(basename(path));
    try {
        const record = id === undefined ? undefined : await cases.read(id);
        return record === undefined ? undefined : [...record.header.tasks, ...taskIdsIn(`${record.header.title}\n${record.body}`)];
    }
    catch {
        return undefined;
    }
}
/**
 * A reader of the register's tasks for one question. The working set answers for a task active or finished recently;
 * only for an id it lacks is the whole history read, as its cost grows with every task the team ever wrote. Each of
 * the two is read when first needed and at most once.
 */
function taskReader(register) {
    const recent = readOnce(() => register.snapshot());
    const everything = readOnce(() => register.history());
    return async (id) => {
        const working = await recent();
        const task = working?.state.tasks.get(id);
        return task !== undefined || working?.retired === null ? task : (await everything())?.state.tasks.get(id);
    };
}
/** What `read` gives, read at the first call and kept; undefined when it throws, which is kept too. */
function readOnce(read) {
    let held;
    return () => (held ??= read().catch(() => undefined));
}
/** The answer of `look`, and false when it throws: a source that fails to open is one that cannot be read. */
async function succeeds(look) {
    try {
        return await look();
    }
    catch {
        return false;
    }
}

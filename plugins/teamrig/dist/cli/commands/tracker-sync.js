import { KIT_NAME } from "../../core/home.js";
import { SecretScanner } from "../../core/secrets.js";
import { formatScopeFile, parseScopeFile } from "../../sync/scope-hold.js";
import { addsOf, heldAt, scopePlace, scopeRequestOf } from "./import-scope.js";
import { connectorState } from "../connector-state.js";
import { GITHUB_SOURCE, isImportSource } from "../../register/model.js";
import { addedTasks } from "../../sync/auto.js";
import { importedTasks, planSync } from "../../sync/plan.js";
import { syncHolders } from "../../sync/retired.js";
import { formatReportersFile, insideReporters, parseReportersFile, reporterLines } from "../../sync/reporters.js";
import { ACTIVE_STATUSES } from "../../register/model.js";
import { plainLine } from "../../core/printable.js";
import { applySteps } from "../../sync/sync.js";
import { connectorOffBy, CONNECTOR_OFF } from "../connector-off.js";
import { connectorTeamOf, HostAdapterError, trackerPortsOf } from "../issue-hosts.js";
import { RefusedError } from "../runtime.js";
import { previewLines, refusedReason, resultLines, SHOWN_LEFT_OUT } from "./issue-sync-lines.js";
import { clockMarking, repoThreads } from "./issue-clock.js";
/** The scope store in each connector's state folder (connector-state.ts). */
export function fileScopeStore(files, paths) {
    return {
        read: async (id) => parseScopeFile((await files.read(connectorState(paths, id).scope)) ?? ''),
        write: (id, places) => files.write(connectorState(paths, id).scope, formatScopeFile(places)),
    };
}
/** The reporter store in each connector's state folder (connector-state.ts). */
export function fileReporterStore(files, paths) {
    return {
        read: async (id) => parseReportersFile((await files.read(connectorState(paths, id).reporters)) ?? ''),
        write: (id, seen) => files.write(connectorState(paths, id).reporters, formatReportersFile(seen)),
    };
}
/** The end of a run that reads no other tracker, as one given `--repo` does. */
export const NO_TRACKER_SYNC = { ends: [], written: 0, added: [], failures: [], scopeHolds: [], threads: [], clocked: [] };
/**
 * The ids of the connectors, other than GitHub, whose section the team wrote under `connectors` and whose issues the
 * register can hold as an import (register/model.ts): GitHub's import reads `github.repos` on its own.
 */
export function importConnectors(config) {
    return Object.keys(config.connectors).filter((id) => isImportSource(id) && id !== GITHUB_SOURCE);
}
/**
 * The inbound half of `issue sync` for every tracker other than GitHub (importConnectors): for each place its section
 * names (ConnectorPorts.targets), it lists the issues, plans the writes as GitHub's import does (sync/plan.ts) and,
 * unless the run is a preview, writes them as the connector's source; an automatic run adds nothing at a place whose
 * scope is new or wider than a person last took with `--yes`, and gives the lead a line (scope-hold.ts). It reads no pull requests, mentions or security issues, and
 * pushes nothing: those are a code host's, or GitHub's alone. An issue is routed by the team's area labels, else to
 * the lead: `github.owners` and the sessions of `github.repos` name GitHub logins and repositories, never another
 * tracker's people or places. `TEAMRIG_CONNECTOR_<ID>=off` turns one connector's import off on this machine.
 */
export async function syncTrackers(run, say) {
    const ends = [];
    const added = [];
    const failures = [];
    const scopeHolds = [];
    const threads = [];
    const clocked = [];
    let written = 0;
    const write = run.kind !== 'preview';
    const rules = { ...run.rules, owners: new Map(), repoSessions: new Map() };
    for (const id of importConnectors(run.config)) {
        const offBy = connectorOffBy(run.runtime.env, id);
        if (offBy !== undefined) {
            say(`OFF ${offBy}=${CONNECTOR_OFF} turns the ${id} import off on this machine; nothing of it was read or written`);
            continue;
        }
        const built = await portsFor(run, id);
        if (built.kind === 'broken') {
            say(`${built.end === 'refused' ? 'REFUSED' : 'FAILED'} the ${id} import: ${built.reason}; nothing of it was read or written`);
            ends.push(built.end);
            failures.push({ repo: id, reason: built.reason });
            continue;
        }
        const { ports } = built;
        const leftScope = leftScopeLines(id, ports.targets, [...(await run.register.snapshot()).state.tasks.values()], ports.refs.parseRef);
        if (ports.targets.length === 0) {
            say(`OFF connectors.${id} names no place to read; nothing of it was read or written`);
            leftScope.forEach(say);
            continue;
        }
        const tracker = { source: id, name: ports.tracker.name, refOf: ports.refs.refOf, pageOf: ports.refs.pageOf };
        // The tracker marks whose post is the team's answer (tracker.clocks); one that cannot keeps every clock as it was.
        const marking = clockMarking(ports.tracker, new Set());
        if (write && marking.kind === 'off') {
            say(marking.line);
        }
        const told = new Set();
        const planned = { adds: 0 };
        const taken = await run.scopes.read(id);
        const places = new Map(taken);
        const seen = await run.reporters.read(id);
        const reporters = new Set(seen);
        let wrote = 0;
        for (const target of ports.targets) {
            const end = await syncTarget(run, { ports, tracker, rules, told, planned, places, seen, reporters }, target, say);
            ends.push(end.end);
            added.push(...end.added);
            failures.push(...end.failures);
            scopeHolds.push(...end.scopeHolds);
            wrote += end.written;
            if (end.threads !== undefined) {
                threads.push(...end.threads);
                clocked.push(target);
            }
        }
        if (write && formatScopeFile(places) !== formatScopeFile(taken)) {
            await run.scopes.write(id, places);
        }
        // Only a person's --yes takes a reporter, so an automatic run keeps marking a new one until someone has seen it.
        if (run.kind === 'yes' && formatReportersFile(reporters) !== formatReportersFile(seen)) {
            await run.reporters.write(id, reporters);
        }
        written += wrote;
        leftScope.forEach(say);
        say(write
            ? `WROTE ${wrote} change(s) to the task list as ${id}; ${ports.tracker.name} was only read`
            : `PREVIEW nothing was written; ${KIT_NAME} issue sync --yes writes the above as ${id}`);
    }
    return { ends, written, added, failures, scopeHolds, threads, clocked };
}
/**
 * One line per place that still holds open tasks imported from connector `id` but that its section no longer names
 * (`targets`), preview and write alike. The import is inbound only, so it reads nothing of such a place and touches
 * none of its tasks: they are neither closed nor held, and come back into the import when the place is named again.
 * Sorted by place, so the lines read the same each run.
 */
export function leftScopeLines(id, targets, tasks, parseRef) {
    const named = new Set(targets);
    const open = new Map();
    for (const task of importedTasks(tasks, id).values()) {
        const at = task.ref === null || !ACTIVE_STATUSES.includes(task.status) ? undefined : parseRef(task.ref);
        if (at !== undefined && !named.has(at.repo)) {
            open.set(at.repo, (open.get(at.repo) ?? 0) + 1);
        }
    }
    return [...open]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([place, count]) => `LEFT SCOPE ${place}: connectors.${id} no longer names it, so nothing of it is read; its ${count} open task(s) stay as they are`);
}
/**
 * Builds the ports of connector `id`. A section the adapter refuses, or an adapter that gives no tracker, ends only
 * that connector's import, so a wrong Jira key never stops GitHub's import in the same run.
 */
async function portsFor(run, id) {
    try {
        return { kind: 'built', ports: await trackerPortsOf(id, run.runtime, new SecretScanner(run.config.register.secretPatterns), connectorTeamOf(run.team, run.config), run.load) };
    }
    catch (error) {
        if (error instanceof RefusedError) {
            return { kind: 'broken', end: 'refused', reason: error.message };
        }
        if (error instanceof HostAdapterError) {
            return { kind: 'broken', end: 'failed', reason: error.message };
        }
        throw error;
    }
}
async function syncTarget(run, on, target, say) {
    const failed = (reason) => {
        say(`FAILED ${target}: ${reason}; its tasks stay as they are`);
        return { end: 'failed', written: 0, added: [], failures: [{ repo: target, reason }], scopeHolds: [], threads: undefined };
    };
    const reach = await on.ports.tracker.reach(target, 'read');
    if (reach.kind === 'unreachable') {
        return failed(reach.reason);
    }
    if (!on.told.has(reach.scope)) {
        on.told.add(reach.scope);
        say(`ACCESS ${reach.access}`);
    }
    const tasks = [...(await run.register.snapshot()).state.tasks.values()];
    const imported = importedTasks(tasks, on.tracker.source);
    const active = [...imported.values()].filter((task) => ACTIVE_STATUSES.includes(task.status));
    const request = scopeRequestOf(run.config.sync.scope, on.rules.acceptLabel, heldAt(target, active, on.ports.refs.parseRef));
    const read = await on.ports.tracker.list(target, run.since, request);
    if (read.kind === 'failed') {
        return failed(read.reason);
    }
    read.notes.forEach((note) => say(`NOTE ${target}: ${note}`));
    const refOf = (issue) => on.tracker.refOf({ repo: target, number: issue.number });
    const planHolders = await syncHolders(read.issues, tasks, on.rules, on.tracker, run.history);
    const scoped = scopePlace({ kind: run.kind, source: on.tracker.source, target, sync: run.config.sync, request: { ...request, people: read.people ?? [], ...(read.pick === undefined ? {} : { pick: read.pick }) }, taken: on.places.get(target), active: active.length, plannedAdds: on.planned.adds, refOf, cut: read.cut === true }, read.issues, (issues) => planSync(issues, planHolders.imported, on.rules, on.tracker, planHolders.linked, planHolders.archived));
    if (scoped.place !== undefined) {
        on.places.set(target, scoped.place);
    }
    const { plan, scopeHolds } = scoped;
    on.planned.adds += addsOf(plan);
    // A ruled issue's TRUST line already says why it was kept out, so the LEFT OUT line names only the others.
    const ruled = new Set(scoped.issues.filter((issue) => issue.ruled !== undefined).map((issue) => issue.number));
    const inside = insideReporters(scoped.issues);
    inside.forEach((reporter) => on.reporters.add(reporter.id));
    const leftOut = [
        ...scoped.scopeLines,
        ...trustLines(target, scoped.issues, refOf),
        ...reporterLines(target, inside, on.seen),
        ...scoped.heldLines,
        ...leftOutLine(target, plan.leftOut.filter((number) => !ruled.has(number)).flatMap((number) => on.tracker.refOf({ repo: target, number }) ?? [])),
    ];
    if (run.kind === 'preview') {
        [...previewLines(target, plan, read.cut === true), ...leftOut].forEach(say);
        return { end: 'ok', written: 0, added: [], failures: [], scopeHolds, threads: undefined };
    }
    const outcomes = await applySteps(run.register, on.tracker.source, plan.steps);
    [...resultLines(target, plan, outcomes), ...leftOut].forEach(say);
    const refused = refusedReason(outcomes);
    const mark = await teamMarking(on, target, read.people ?? [], say);
    // Against the tasks as written, so an issue the import just took is held by its new task.
    const threads = mark === undefined ? undefined : repoThreads(on.tracker.source, read.issues, [...(await run.register.snapshot()).state.tasks.values()], on.rules, mark, refOf);
    return {
        end: refused === undefined ? 'ok' : 'refused',
        written: outcomes.filter((outcome) => outcome.result.ok).length,
        added: addedTasks(outcomes),
        failures: refused === undefined ? [] : [{ repo: target, reason: refused }],
        scopeHolds,
        threads,
    };
}
/**
 * The response clock's marking of the posts of `target` (clockMarking), undefined for a tracker that cannot tell the
 * team's posts from others'. The team is the accounts the list named as its people and the signed-in account, read
 * even when the list named none (a scope of `all`, or a place's own pick), since our answers are posted with it. When
 * no account is the team's, a NOTE says every comment there waits on an answer.
 */
async function teamMarking(on, target, people, say) {
    const marks = on.ports.tracker.clocks;
    if (marks === undefined) {
        return undefined;
    }
    const viewer = await on.ports.tracker.viewer(target);
    const team = new Set([...people, ...(viewer.kind === 'found' ? [viewer.login] : [])].filter((login) => login !== '').map((login) => login.toLowerCase()));
    if (team.size === 0) {
        say(`NOTE ${target}: no account reads as the team's on ${on.ports.tracker.name}, so every comment there is an outsider's and waits on an answer`);
    }
    return (post) => marks.markPost(post, team);
}
/**
 * Why the tracker's own trust rule (sync/trust-rule.ts) let in or kept out each open issue of a place, one TRUST line
 * per verdict and block, by ref only (the text is the issue's, never shown here), at most SHOWN_LEFT_OUT refs a line,
 * then how many more; lines that let in come first. A verdict whose fact could not be read says so: the issues that
 * failed for one block share a line, its distinct reasons each shown once with a count, at most SHOWN_FAILED_REASONS,
 * so a site whose reads fail in many ways still prints one line a block. An issue judged by its authors' ties (no
 * `ruled`) gets no line: the LEFT OUT line tells those.
 */
export function trustLines(target, issues, refOf) {
    const groups = new Map();
    for (const issue of issues) {
        const ref = refOf(issue);
        if (issue.state !== 'open' || issue.ruled === undefined || ref === undefined) {
            continue;
        }
        const { ruled } = issue;
        const key = `${ruled.trusted ? 'let in' : 'kept out'}, ${plainLine(ruled.why)}`;
        const group = groups.get(key) ?? { refs: [], failed: new Map() };
        group.refs.push(ref);
        if (!ruled.trusted && ruled.failed !== undefined) {
            const reason = plainLine(ruled.failed);
            group.failed.set(reason, (group.failed.get(reason) ?? 0) + 1);
        }
        groups.set(key, group);
    }
    return [...groups]
        .sort(([a], [b]) => Number(b.startsWith('let in')) - Number(a.startsWith('let in')))
        .map(([why, { refs, failed }]) => {
        const more = refs.length - SHOWN_LEFT_OUT;
        return `TRUST ${target}: ${refs.length} ${why}${failedReasons(failed)}: ${refs.slice(0, SHOWN_LEFT_OUT).join(' ')}${more > 0 ? ` and ${more} more` : ''}`;
    });
}
/** How many distinct failure reasons one TRUST line shows before it counts the rest. */
export const SHOWN_FAILED_REASONS = 3;
/**
 * The distinct reasons a block's reads failed, as ` (reason)` for one issue, else each reason with its count, the most
 * frequent first, at most SHOWN_FAILED_REASONS, then how many more; empty when no read failed.
 */
function failedReasons(failed) {
    if (failed.size === 0) {
        return '';
    }
    const ranked = [...failed].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
    const single = ranked.length === 1 && ranked[0]?.[1] === 1;
    const shown = ranked.slice(0, SHOWN_FAILED_REASONS).map(([reason, count]) => (single ? reason : `${reason} x${count}`));
    const more = ranked.length - SHOWN_FAILED_REASONS;
    return ` (${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''})`;
}
/**
 * The line naming, by ref only, the open issues of a place the trust rule (sync/trust.ts) kept out: at most
 * SHOWN_LEFT_OUT, then how many more; none when it kept none out.
 */
function leftOutLine(target, refs) {
    if (refs.length === 0) {
        return [];
    }
    const more = refs.length - SHOWN_LEFT_OUT;
    return [`LEFT OUT ${target}: ${refs.length} open issue(s) the trust rule kept out: ${refs.slice(0, SHOWN_LEFT_OUT).join(' ')}${more > 0 ? ` and ${more} more` : ''}`];
}

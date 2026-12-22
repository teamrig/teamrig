import { folderReposOf, placementInDoubt, teamrigIssueCall } from "../hooks/gh-write-refusals.js";
import { ghCallOf, mayBeGhCall } from "../hooks/gh-writes.js";
import { ghTextsOf } from "./gh-text.js";
import { LINE_LOOKUP_MS } from "./visibility.js";
import { hitList, publicTextHits } from "./words.js";
/** What a warning tells the session to do instead. */
const ROUTE = 'Reword it (`teamrig public-text check` shows each place), or post it to the team\'s private tracker instead.';
/** Why a program only known when the line runs has no destination the check can trust. */
const OPAQUE = 'the program is only known when the line runs, and may carry its own repository flag';
/**
 * The one repository a gh write lands on; a call that may land on none or several counts as public. A program only
 * known when the line runs (`$GH`) may hold words of its own, `--repo` among them, so it is never placed.
 */
function destinationOf(args, dir, env, doubt, opaque) {
    const call = ghCallOf(args);
    if (call.kind === 'read') {
        return undefined;
    }
    if (call.kind === 'unplaced') {
        return { kind: 'unplaced', why: call.why };
    }
    if (opaque) {
        return { kind: 'unplaced', why: OPAQUE };
    }
    const folder = call.target.folder ? folderReposOf(dir, env, doubt) : [];
    if (folder === undefined) {
        return { kind: 'unplaced', why: 'the repository of the folder it runs in cannot be read' };
    }
    const repos = [...new Set([...call.target.repos, ...folder])];
    const [repo] = repos;
    return repos.length === 1 && repo !== undefined ? { kind: 'repo', repo } : { kind: 'unplaced', why: repos.length === 0 ? 'it names no repository' : 'it may reach more than one repository' };
}
/** What one piece of text holds: its hits, or why it cannot be read. */
async function findingOf(text, dir, env) {
    if (text.kind === 'unreadable') {
        return `${text.source} cannot be read (${text.why}): write the text to a file and pass it with a file flag`;
    }
    let body;
    try {
        body = text.kind === 'text' ? text.text : await env.readFile(text.path, dir);
    }
    catch {
        body = undefined;
    }
    if (body === undefined) {
        return `${text.source} names a file the check cannot read`;
    }
    const hits = publicTextHits(body, env.words);
    return hits.length === 0 ? undefined : `${text.source} holds ${hitList(hits)}`;
}
/**
 * What one gh write sends that the check flags, or undefined when it sends nothing flagged. The text is read first,
 * so a write of clean text never asks the host anything.
 */
async function findingsOf(args, dir, opaque, ghEnv, doubt, env) {
    const texts = ghTextsOf(args);
    if (texts.length === 0) {
        return undefined;
    }
    const destination = destinationOf(args, dir, ghEnv, doubt, opaque);
    if (destination === undefined) {
        return undefined;
    }
    const findings = (await Promise.all(texts.map((text) => findingOf(text, dir, env)))).filter((finding) => finding !== undefined);
    return findings.length === 0 ? undefined : { label: labelOf(args, env.words), destination, findings };
}
/**
 * Each repository's visibility, all asked at once under one deadline for the line, so a line of many writes waits no
 * longer than one: the guards share the hook's time. A repository with no answer by then, or whose lookup throws, is
 * left out, which counts as public.
 */
async function visibilitiesOf(repos, env) {
    const answers = new Map();
    if (repos.length === 0) {
        return answers;
    }
    let timer;
    const deadline = new Promise((resolve) => {
        timer = setTimeout(resolve, env.lookupMs ?? LINE_LOOKUP_MS);
    });
    const lookups = Promise.all(repos.map(async (repo) => {
        try {
            answers.set(repo, await env.visibility(repo));
        }
        catch {
            // No answer counts as public.
        }
    }));
    try {
        await Promise.race([lookups, deadline]);
    }
    finally {
        clearTimeout(timer);
    }
    // A copy: an answer that comes after the deadline does not count.
    return new Map(answers);
}
/** The warning for a flagged write. */
function warningOf(finding) {
    const { destination } = finding;
    const where = destination.kind === 'repo' ? `${destination.repo}, a public repository` : `a repository the check cannot place (${destination.why}), so it counts as public`;
    return `teamrig public-text check (warn only): \`${finding.label}\` sends text to ${where}: ${finding.findings.join('; ')}. ${ROUTE}`;
}
/**
 * The call as a warning names it: its command words (`gh issue comment`, `gh api POST <endpoint>`), never a flag's
 * value, since `gh api` takes its fields before the endpoint too. A label that would itself hold private text is cut
 * to `gh`, so the warning never repeats what it warns of.
 */
function labelOf(args, words) {
    const call = ghCallOf(args);
    const what = call.kind === 'read' ? 'gh' : call.what;
    return publicTextHits(what, words).length === 0 ? what : 'gh';
}
/**
 * The warnings for each raw gh write on the line: its `gh` runs, and each program only known when it runs whose words
 * read as a gh call, which has no folder the check can tell.
 */
export async function publicTextWarnings(runs, ghEnv, env) {
    const calls = [
        ...runs.programs.filter((run) => run.name === 'gh').map((run) => ({ args: run.args, dir: run.dir, opaque: false })),
        ...runs.opaque.filter((run) => mayBeGhCall(run.args) && !teamrigIssueCall(run.args)).map((run) => ({ args: run.args, dir: undefined, opaque: true })),
    ];
    if (calls.length === 0) {
        return [];
    }
    const doubt = placementInDoubt(runs);
    const flagged = (await Promise.all(calls.map(({ args, dir, opaque }) => findingsOf(args, dir, opaque, ghEnv, doubt, env)))).filter((finding) => finding !== undefined);
    const repos = [...new Set(flagged.flatMap(({ destination }) => (destination.kind === 'repo' ? [destination.repo] : [])))];
    const visibility = await visibilitiesOf(repos, env);
    return flagged.filter(({ destination }) => destination.kind !== 'repo' || visibility.get(destination.repo) !== 'private').map(warningOf);
}

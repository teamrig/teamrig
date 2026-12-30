import { heldOrFailed, withReads } from "./held-port.js";
function pullTexts({ title, head, failedJobs }) {
    return [["a pull request's title", title], ["a pull request's branch name", head], ...failedJobs.map(({ name }) => ["a failed job's name", name])];
}
function heldPulls(codeHost, listed) {
    const pulls = listed.kind === 'listed' ? [...listed.open, ...listed.changed] : [];
    return heldOrFailed(codeHost.name, listed, pulls.flatMap(pullTexts));
}
function heldJobLog(codeHost, log) {
    const step = log.kind === 'read' && log.step !== undefined ? [["a failed step's name", log.step]] : [];
    return heldOrFailed(codeHost.name, log, log.kind === 'read' ? [...step, ["a job's log", log.lines]] : []);
}
function heldPosts(codeHost, read) {
    return heldOrFailed(codeHost.name, read, read.kind === 'read' ? read.posts.map(({ text }) => ["a post's text", text]) : []);
}
function commitTexts({ subject, files }) {
    return [["a commit's subject", subject], ...files.flatMap(({ patch }) => (patch === null ? [] : [["a commit's patch", patch]]))];
}
function heldPullWork(codeHost, read) {
    return heldOrFailed(codeHost.name, read, read.kind === 'read' ? read.commits.flatMap(commitTexts) : []);
}
/** Each read passes on all it was asked: a wrapper naming fewer arguments than the port still type-checks, and would drop the rest (T8209). */
function checkedReads(codeHost) {
    return {
        posts: async (...asked) => heldPosts(codeHost, await codeHost.posts(...asked)),
        pulls: async (...asked) => heldPulls(codeHost, await codeHost.pulls(...asked)),
        jobLog: async (...asked) => heldJobLog(codeHost, await codeHost.jobLog(...asked)),
        pullWork: async (...asked) => heldPullWork(codeHost, await codeHost.pullWork(...asked)),
    };
}
/** `codeHost` with its text reads checked and all else as the connector built it (`withReads`). */
export function heldCodeHost(codeHost) {
    return withReads(codeHost, checkedReads(codeHost));
}

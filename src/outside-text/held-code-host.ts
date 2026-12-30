import type { CodeHost, HostCommit, HostJobLog, HostPulls, HostPullWork } from '../issues/host.ts';
import type { HostPosts } from '../issues/post.ts';
import type { HostPull } from '../issues/pull.ts';
import { heldOrFailed, withReads, type GivenText } from './held-port.ts';

/** A connector's code host as the core is given it, checked as its tracker is (`heldTracker`). */

/** The reads of a code host that give text someone outside wrote. A read added to the port that gives one belongs here. */
type TextReads = { readonly [Name in 'pulls' | 'jobLog' | 'posts' | 'pullWork']: CodeHost[Name] };

function pullTexts({ title, head, failedJobs }: HostPull): GivenText[] {
  return [["a pull request's title", title], ["a pull request's branch name", head], ...failedJobs.map(({ name }): GivenText => ["a failed job's name", name])];
}

function heldPulls(codeHost: CodeHost, listed: HostPulls): HostPulls {
  const pulls = listed.kind === 'listed' ? [...listed.open, ...listed.changed] : [];
  return heldOrFailed(codeHost.name, listed, pulls.flatMap(pullTexts));
}

function heldJobLog(codeHost: CodeHost, log: HostJobLog): HostJobLog {
  const step: GivenText[] = log.kind === 'read' && log.step !== undefined ? [["a failed step's name", log.step]] : [];
  return heldOrFailed(codeHost.name, log, log.kind === 'read' ? [...step, ["a job's log", log.lines]] : []);
}

function heldPosts(codeHost: CodeHost, read: HostPosts): HostPosts {
  return heldOrFailed(codeHost.name, read, read.kind === 'read' ? read.posts.map(({ text }) => ["a post's text", text] as const) : []);
}

function commitTexts({ subject, files }: HostCommit): GivenText[] {
  return [["a commit's subject", subject], ...files.flatMap(({ patch }): GivenText[] => (patch === null ? [] : [["a commit's patch", patch]]))];
}

function heldPullWork(codeHost: CodeHost, read: HostPullWork): HostPullWork {
  return heldOrFailed(codeHost.name, read, read.kind === 'read' ? read.commits.flatMap(commitTexts) : []);
}

/** Each read passes on all it was asked: a wrapper naming fewer arguments than the port still type-checks, and would drop the rest (T8209). */
function checkedReads(codeHost: CodeHost): TextReads {
  return {
    posts: async (...asked) => heldPosts(codeHost, await codeHost.posts(...asked)),
    pulls: async (...asked) => heldPulls(codeHost, await codeHost.pulls(...asked)),
    jobLog: async (...asked) => heldJobLog(codeHost, await codeHost.jobLog(...asked)),
    pullWork: async (...asked) => heldPullWork(codeHost, await codeHost.pullWork(...asked)),
  };
}

/** `codeHost` with its text reads checked and all else as the connector built it (`withReads`). */
export function heldCodeHost(codeHost: CodeHost): CodeHost {
  return withReads(codeHost, checkedReads(codeHost));
}

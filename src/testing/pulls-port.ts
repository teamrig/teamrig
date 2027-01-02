import type { CodeHostPullsPort } from '../conformance/index.ts';
import type { CodeHost } from '../plugin-api/index.ts';

/**
 * The reads a code host's contract spec binds: its pull requests and failed logs, and the two capabilities a code host
 * may lack. One that lacks either throws, so the spec of an adapter that claims the feature fails at its binding.
 */
export function pullsPortOf(host: CodeHost): CodeHostPullsPort {
  const { changedFiles, headPulls } = host;
  if (changedFiles === undefined || headPulls === undefined) {
    throw new Error(`the code host does not read ${changedFiles === undefined ? "a pull request's changed files" : "its branches' pull requests"}, so the code host pulls contract cannot hold it`);
  }
  return { pulls: (repo, since) => host.pulls(repo, since), jobLog: (repo, jobId) => host.jobLog(repo, jobId), changedFiles, headPulls };
}

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_COMMITS } from '../../src/config/defaults.ts';
import type { GitRun } from '../../src/core/git-run.ts';
import type { GitRunner } from '../../src/push-guard/git.ts';
import { checkCommitSubjects } from './commit-subjects.ts';
import { runRangeCheck, type RangeCheck, type RangeCheckDeps } from './range-check.ts';
import { checkCommitSizes } from './size-rule.ts';

const CHECKS: readonly { readonly name: string; readonly check: RangeCheck }[] = [
  { name: 'size rule', check: (ends, deps) => checkCommitSizes(ends, { ...deps, rule: DEFAULT_COMMITS }) },
  { name: 'commit subjects', check: checkCommitSubjects },
];

/** A git that needs `answerMs` to answer, stopped as the kit's runner stops it when its limit is shorter. */
function gitTaking(answerMs: number): GitRunner {
  const answered: GitRun = { status: 0, stdout: '', stderr: '' };
  const stopped: GitRun = { status: null, stdout: '', stderr: '', unanswered: 'spawnSync git ETIMEDOUT' };
  return (_dir, _args, timeoutMs) => (timeoutMs < answerMs ? stopped : answered);
}

function depsWith(git: GitRunner, lines: string[] = []): RangeCheckDeps {
  return { dir: process.cwd(), env: {}, readText: () => Promise.reject(new Error('no event to read')), git, out: (line) => lines.push(line) };
}

describe('runRangeCheck', () => {
  for (const { name, check } of CHECKS) {
    it(`passes the ${name} check on a host where git takes 30 s to list the commits (T7860)`, async () => {
      const lines: string[] = [];
      assert.equal(await runRangeCheck(['--base', 'main'], check, depsWith(gitTaking(30_000), lines)), 0);
      assert.match(lines.join('\n'), /0 commit\(s\) in main\.\.HEAD/);
    });

    it(`fails the ${name} check, naming why, when git never answers`, async () => {
      await assert.rejects(runRangeCheck([], check, depsWith(gitTaking(Number.POSITIVE_INFINITY))), /ETIMEDOUT/);
    });
  }
});

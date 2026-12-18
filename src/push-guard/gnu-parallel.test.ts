import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { evaluatedNames, isGnuParallel } from './gnu-parallel.ts';
import { findGitInvocations, type GitInvocations } from './invocations.ts';
import { staticWord } from './launchers.ts';

const CWD = resolve('/work/app');
const unset = { config: () => ({ kind: 'unset' as const }) };

function find(command: string): GitInvocations {
  return findGitInvocations(command, { cwd: CWD, home: '/u', dialect: 'bash', git: unset });
}

/** `PUSH` when a push is found, `DOUBT` when the guard doubts, `pass` otherwise. */
function outcome(command: string): string {
  const found = find(command);
  return found.invocations.some((invocation) => invocation.subcommand === 'push') ? 'PUSH' : found.doubts.length > 0 ? 'DOUBT' : 'pass';
}

const X = "'git push origin main'";

/** Each entry point the GNU parallel package installs, as a line starts it; parset's first word is its names. */
const ENTRY_POINTS: readonly string[] = ['parallel', 'sem', 'env_parallel', 'env_parallel.bash', 'env_parallel.zsh', 'parset out', 'env_parset out', 'niceload'];

/** Each route a command reaches an entry point by: its arguments, after `:::`, and stdin from a pipe or a here-string. */
const ROUTES: readonly ((entry: string) => string)[] = [
  (entry) => `${entry} ${X}`,
  (entry) => `${entry} ::: ${X}`,
  (entry) => `echo ${X} | ${entry}`,
  (entry) => `${entry} <<< ${X}`,
];

describe('GNU parallel entry points', () => {
  it('names every entry point of the package and nothing that only starts like one', () => {
    for (const name of ['parallel', 'sem', 'env_parallel', 'env_parallel.bash', 'env_parallel.fish', 'parset', 'env_parset', 'niceload']) {
      assert.equal(isGnuParallel(name), true, name);
    }
    for (const name of ['parallelize', 'semaphore', 'env_parallel.', 'env', 'parsetx', 'nice']) {
      assert.equal(isGnuParallel(name), false, name);
    }
  });

  it("gives parset's and env_parset's first word as the names they evaluate, and no word for any other program", () => {
    const names = staticWord('a,b');
    assert.equal(evaluatedNames('parset', [names, staticWord('echo')]), names);
    assert.equal(evaluatedNames('env_parset', [names]), names);
    assert.equal(evaluatedNames('parset', []), undefined);
    assert.equal(evaluatedNames('parallel', [names]), undefined);
    assert.equal(evaluatedNames('sem', [names]), undefined);
  });
});

describe('findGitInvocations: GNU parallel entry points (T7330)', () => {
  it('doubts a push handed to each entry point by each route', () => {
    for (const entry of ENTRY_POINTS) {
      for (const route of ROUTES) {
        const line = route(entry);
        assert.equal(outcome(line), 'DOUBT', line);
      }
    }
  });

  it("doubts sem's other forms and a push written as bare words", () => {
    for (const line of [`sem --fg ${X}`, `sem -j 2 --id x ${X}`, 'sem git push origin main', 'env_parallel git push origin main', 'niceload -L 4 git push origin main']) {
      assert.equal(outcome(line), 'DOUBT', line);
    }
  });

  it('says which entry point it hands the push, and always asks', () => {
    assert.deepEqual(find(`sem --fg ${X}`).doubts, [{ reason: 'it hands sem a command that pushes, which sem runs where the guard cannot read it', gated: false }]);
    assert.deepEqual(find(`env_parallel.zsh ::: ${X}`).doubts, [
      { reason: 'it hands env_parallel.zsh a command that pushes, which env_parallel.zsh runs where the guard cannot read it', gated: false },
    ]);
  });

  it("doubts a push in parset's names word, which it evaluates as shell code", () => {
    for (const setter of ['parset', 'env_parset']) {
      for (const names of ["'a;git push origin main'", "'a$(git push origin main)'", "'a`git push origin main`'", '"a;git pu\'\'sh origin main"']) {
        const line = `${setter} ${names} echo ::: 1`;
        assert.equal(outcome(line), 'DOUBT', line);
      }
    }
  });

  it('asks on a push line only, when a pipe feeds an entry point commands it cannot read', () => {
    assert.deepEqual(find('cat jobs.txt | sem').doubts, [{ reason: 'it pipes commands into sem, which runs them where the guard cannot read them', gated: true }]);
    assert.deepEqual(find('cat names | parset out echo').doubts, [{ reason: 'it pipes commands into parset, which runs them where the guard cannot read them', gated: true }]);
  });

  it('leaves the entry points as they were when nothing they run pushes', () => {
    for (const line of [
      'parset a,b echo ::: 1 2',
      'parset out seq ::: 3',
      "env_parset 'a b' echo ::: 1 2",
      'sem --fg sleep 1',
      'sem --wait',
      'env_parallel echo ::: a b',
      'env_parallel.bash --install',
      'niceload -L 4 make',
      'parallel gzip ::: *.log',
      'echo uptime | env_parallel',
      'parallel echo ::: push',
    ]) {
      assert.equal(outcome(line), 'pass', line);
    }
  });
});

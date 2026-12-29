import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakePriorities } from '../testing/fake-priorities.ts';
import { NODE_PRIORITIES, STEP_PRIORITY } from './priority.ts';
import { effectiveGitSettings, gitEnvironment, outcome, queriesBy, query, queryBytes, queryLine, runGit, unansweredIn, unansweredOf, type GitRun, type GitRunner } from './git-run.ts';

describe('git hardening (T6144)', () => {
  /** A repo whose own config names an fsmonitor program that leaves a marker file outside it when git starts it. */
  function repoWithFsmonitor(): { readonly repo: TempRepo; readonly marker: string } {
    const repo = new TempRepo('git-run-fsmonitor').init();
    repo.write('a.txt', 'a\n');
    repo.git('add', 'a.txt');
    repo.git('commit', '-q', '-m', 'first');
    const marker = join(repo.outside, 'fsmonitor-ran');
    repo.git('config', 'core.fsmonitor', `echo ran > "${marker.replaceAll('\\', '/')}"`);
    return { repo, marker };
  }

  it("is what a plain git lacks: the repository's fsmonitor program runs on an index refresh", () => {
    const { repo, marker } = repoWithFsmonitor();
    try {
      spawnSync('git', ['status', '--porcelain'], { cwd: repo.dir, env: repo.env, encoding: 'utf8', timeout: 30_000 });
      assert.equal(existsSync(marker), true, 'the control run started the fsmonitor program');
    } finally {
      repo.remove();
    }
  });

  it("keeps runGit, query and queryBytes from starting the repository's fsmonitor program", () => {
    const { repo, marker } = repoWithFsmonitor();
    try {
      assert.equal(runGit(repo.dir, ['status', '--porcelain']).status, 0);
      assert.notEqual(query(repo.dir, ['diff', '--stat']), undefined);
      assert.notEqual(queryBytes(repo.dir, ['status', '--porcelain'], '', 1024 * 1024), undefined);
      assert.equal(existsSync(marker), false, 'no fsmonitor program ran');
    } finally {
      repo.remove();
    }
  });
});

describe('gitEnvironment', () => {
  it('drops the variables that point git at another repository, in any case, and keeps the rest', () => {
    assert.deepEqual(gitEnvironment({ GIT_DIR: '/repo/.git', git_index_file: 'index', GIT_WORK_TREE: '/repo', GIT_AUTHOR_NAME: 'Dana', PATH: '/bin' }), {
      GIT_AUTHOR_NAME: 'Dana',
      PATH: '/bin',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
    });
  });

  it("turns git's prompts off whatever the caller set, in any case (T4897)", () => {
    assert.deepEqual(gitEnvironment({ GIT_TERMINAL_PROMPT: '1', git_askpass: '/opt/askpass', SSH_ASKPASS: '/opt/ssh-askpass' }), {
      SSH_ASKPASS: '/opt/ssh-askpass',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
    });
  });

  it('has git fail at once where it would ask a person for a key, running no askpass program (T4897)', () => {
    const repo = new TempRepo('git-run-prompt').init();
    try {
      const globalConfig = repo.write('../outside/gitconfig', '');
      const env = gitEnvironment({ ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1', SSH_ASKPASS: 'teamrig-no-such-ssh-askpass' });
      const asked = spawnSync('git', ['-c', 'core.askPass=teamrig-no-such-askpass', 'credential', 'fill'], { cwd: repo.dir, env, input: 'protocol=https\nhost=example.test\n\n', encoding: 'utf8', timeout: 30_000 });
      assert.notEqual(asked.status, 0);
      assert.equal(asked.signal, null, 'git ended by itself, waiting on no prompt');
      assert.match(asked.stderr, /terminal prompts disabled/u);
      assert.doesNotMatch(asked.stderr, /no-such/u, 'no askpass program was run');
    } finally {
      repo.remove();
    }
  });
});

describe('effectiveGitSettings', () => {
  it('shows what git applies: settings from the environment, and the repository GIT_DIR names', () => {
    const here = new TempRepo('git-settings-here').init();
    const other = new TempRepo('git-settings-other').init();
    try {
      other.git('config', 'http.sslVerify', 'false');
      const given = effectiveGitSettings(here.dir, { ...here.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.proxy', GIT_CONFIG_VALUE_0: 'x' });
      assert.match(given ?? '', /command\0http\.proxy\nx\0/u);
      assert.doesNotMatch(effectiveGitSettings(here.dir, here.env) ?? 'unread http.sslverify', /http\.sslverify/u);
      assert.match(effectiveGitSettings(here.dir, { ...here.env, GIT_DIR: join(other.dir, '.git') }) ?? '', /local\0http\.sslverify\nfalse\0/u);
    } finally {
      here.remove();
      other.remove();
    }
  });

  it('reads past GIT_CONFIG, which only git config obeys, and reads undefined when git fails', () => {
    const repo = new TempRepo('git-settings-file').init();
    try {
      repo.git('config', 'http.sslVerify', 'false');
      const plain = repo.write('../outside/plain', '[user]\n\tname = plain\n');
      assert.match(effectiveGitSettings(repo.dir, { ...repo.env, GIT_CONFIG: plain }) ?? '', /local\0http\.sslverify\nfalse\0/u);
      assert.equal(effectiveGitSettings(repo.dir, { ...repo.env, GIT_CONFIG_COUNT: 'x' }), undefined);
    } finally {
      repo.remove();
    }
  });

  it('takes its read at normal priority under a lowered step, then goes back below normal (T8292)', () => {
    const repo = new TempRepo('git-settings-priority').init();
    try {
      const priorities = new FakePriorities(new Map([[process.pid, STEP_PRIORITY]]));
      assert.match(effectiveGitSettings(repo.dir, repo.env, priorities) ?? '', /local\0/u);
      assert.deepEqual(priorities.sets, [[process.pid, constants.priority.PRIORITY_NORMAL], [process.pid, STEP_PRIORITY]]);
    } finally {
      repo.remove();
    }
  });
});

describe('runGit and its readers', () => {
  it('reads a query in the folder named, and an empty or failed one as unknown', () => {
    const repo = new TempRepo('git-run').init();
    try {
      assert.equal(queryLine(repo.dir, ['rev-parse', '--is-inside-work-tree']), 'true');
      assert.equal(query(repo.dir, ['rev-parse', '--verify', '--quiet', 'HEAD']), undefined);
      assert.equal(queryLine(repo.dir, ['branch', '--list', 'none']), undefined);
    } finally {
      repo.remove();
    }
  });

  it('gives a failed step the reason git printed, or its exit code when git said nothing', () => {
    const repo = new TempRepo('git-run').init();
    try {
      assert.deepEqual(outcome(runGit(repo.dir, ['status', '--short']), 'status'), { ok: true });
      const refused = outcome(runGit(repo.dir, ['branch', '-D', 'none']), 'branch -D');
      assert.equal(refused.ok, false);
      assert.match(refused.ok ? '' : refused.reason, /none/);
      assert.deepEqual(outcome({ status: 3, stdout: '', stderr: ' ' }, 'git push'), { ok: false, reason: 'git push exited 3' });
      assert.deepEqual(outcome({ status: null, stdout: '', stderr: '' }, 'git push'), { ok: false, reason: 'git push exited without a code' });
    } finally {
      repo.remove();
    }
  });
});

describe('git priority under a lowered step (T7966)', () => {
  // POSIX lets no process without privilege raise a priority, so there git keeps its step's.
  if (process.platform === 'win32') {
    it('runs runGit and queryBytes at normal priority, and leaves the step below normal', () => {
      const repo = new TempRepo('git-run-priority').init();
      const own = NODE_PRIORITIES.of(process.pid);
      const print = ['-c', 'alias.priority=!node -p "os.getPriority()"', 'priority'];
      NODE_PRIORITIES.set(process.pid, STEP_PRIORITY);
      try {
        const normal = String(constants.priority.PRIORITY_NORMAL);
        assert.equal(runGit(repo.dir, print, 60_000).stdout.trim(), normal);
        assert.equal(queryBytes(repo.dir, print, '', 1024, 60_000)?.toString('utf8').trim(), normal);
        assert.equal(NODE_PRIORITIES.of(process.pid), STEP_PRIORITY);
      } finally {
        NODE_PRIORITIES.set(process.pid, own);
        repo.remove();
      }
    });
  }
});

describe('unansweredOf (T3368)', () => {
  it("reads git's own exit, a no too, as an answer", () => {
    for (const status of [0, 1, 128, 255]) {
      assert.equal(unansweredOf({ status, signal: null }), undefined, String(status));
    }
  });

  it('tells a git that did not start, was stopped or died starting from one that answered', () => {
    assert.equal(unansweredOf({ error: new Error('spawnSync git ENOENT'), status: null, signal: null }), 'spawnSync git ENOENT');
    assert.equal(unansweredOf({ status: null, signal: 'SIGTERM' }), 'stopped by SIGTERM');
    assert.equal(unansweredOf({ status: null, signal: null }), 'stopped by a signal');
    assert.equal(unansweredOf({ status: 3_221_225_794, signal: null }), 'ended with 0xC0000142, as a process that died starting does');
    assert.equal(unansweredOf({ status: -1, signal: null }), 'ended with 0xFFFFFFFF, as a process that died starting does');
  });

  it("stretches a run's limit by $TEAMRIG_TIME_SCALE (T5545)", () => {
    const repo = new TempRepo('git-run-scale').init();
    const before = process.env['TEAMRIG_TIME_SCALE'];
    // A git alias that runs a child for 1.5 s, past the 500 ms limit as written and well inside 20 times it.
    const slow = ['-c', 'alias.slow=!node -e "setTimeout(() => {}, 1500)"', 'slow'];
    try {
      process.env['TEAMRIG_TIME_SCALE'] = '1';
      assert.notEqual(runGit(repo.dir, slow, 500).unanswered, undefined, 'stopped at the limit as written');
      process.env['TEAMRIG_TIME_SCALE'] = '20';
      const stretched = runGit(repo.dir, slow, 500);
      assert.equal(stretched.unanswered, undefined, 'answered inside the stretched limit');
      assert.equal(stretched.status, 0);
    } finally {
      if (before === undefined) {
        delete process.env['TEAMRIG_TIME_SCALE'];
      } else {
        process.env['TEAMRIG_TIME_SCALE'] = before;
      }
      repo.remove();
    }
  });

  it('stops queryBytes at the limit it is given, and has it answer inside a longer one (T7724)', () => {
    const repo = new TempRepo('git-run-bytes-limit').init();
    const before = process.env['TEAMRIG_TIME_SCALE'];
    // A git alias that runs a child for 1.5 s: past a 500 ms limit, well inside a 60 s one.
    const slow = ['-c', 'alias.slow=!node -e "setTimeout(() => {}, 1500)"', 'slow'];
    try {
      process.env['TEAMRIG_TIME_SCALE'] = '1';
      assert.equal(queryBytes(repo.dir, slow, '', 1024, 500), undefined, 'stopped at the limit given, both tries');
      assert.notEqual(queryBytes(repo.dir, slow, '', 1024, 60_000), undefined, 'answered inside the longer limit');
    } finally {
      if (before === undefined) {
        delete process.env['TEAMRIG_TIME_SCALE'];
      } else {
        process.env['TEAMRIG_TIME_SCALE'] = before;
      }
      repo.remove();
    }
  });

  it('marks a run git gave no answer to, and none it answered', () => {
    const repo = new TempRepo('git-run').init();
    try {
      assert.equal(runGit(repo.dir, ['rev-parse', '--verify', '--quiet', 'HEAD']).unanswered, undefined, "git's no");
      const missing = join(repo.outside, 'gone');
      const run = runGit(missing, ['status']);
      assert.equal(run.unanswered, `the working folder does not exist: ${missing}`);
      assert.equal(run.missingDir, true);
      assert.equal(queryBytes(missing, ['status'], '', 1024), undefined);
    } finally {
      repo.remove();
    }
  });

  it('names a working folder that does not exist or is a file, while keeping spawnSync ENOENT when the folder exists (#3642)', () => {
    const base = mkdtempSync(join(tmpdir(), 'teamrig-git-run-'));
    try {
      const missing = join(base, 'gone');
      const file = join(base, 'not-a-dir');
      writeFileSync(file, 'x');
      assert.deepEqual(unansweredIn(missing, { error: Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' }), status: null, signal: null }), {
        unanswered: `the working folder does not exist: ${missing}`,
        missingDir: true,
      });
      const fromFile = runGit(file, ['status']);
      assert.equal(fromFile.unanswered, `the working folder is not a directory: ${file}`);
      assert.equal(fromFile.missingDir, true);
      assert.deepEqual(unansweredIn(base, { error: Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' }), status: null, signal: null }), {
        unanswered: 'spawnSync git ENOENT',
      });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('skips retrying queries when the working folder itself does not exist', () => {
    let calls = 0;
    const queries = queriesBy((dir) => {
      calls += 1;
      return { status: null, stdout: '', stderr: '', unanswered: `the working folder does not exist: ${dir}`, missingDir: true };
    });
    assert.equal(queries.query('/missing', ['status']), undefined);
    assert.equal(calls, 1);
  });
});

describe('queriesBy (T2108)', () => {
  const STOPPED: GitRun = { status: null, stdout: '', stderr: '', unanswered: 'stopped by SIGTERM' };
  const answer = (status: number, stdout: string): GitRun => ({ status, stdout, stderr: '' });

  /** A runner that gives `runs` in turn, one per call, and keeps the timeout each call was given. */
  const runner = (runs: readonly GitRun[]): { run: GitRunner; timeouts: (number | undefined)[] } => {
    const timeouts: (number | undefined)[] = [];
    const run: GitRunner = (_dir, _args, timeout) => {
      timeouts.push(timeout);
      return runs[timeouts.length - 1] ?? STOPPED;
    };
    return { run, timeouts };
  };

  it('asks a query git stalled on once more, and reads its answer then', () => {
    const fake = runner([STOPPED, answer(0, 'abc123\n')]);
    assert.equal(queriesBy(fake.run).queryLine('/repo', ['rev-parse', 'HEAD']), 'abc123');
    assert.equal(fake.timeouts.length, 2);
  });

  it('reads two stalls in a row as unknown, and runs it no third time', () => {
    const fake = runner([STOPPED, STOPPED, answer(0, 'late')]);
    assert.equal(queriesBy(fake.run).query('/repo', ['status']), undefined);
    assert.equal(fake.timeouts.length, 2);
  });

  it("never asks git's own no again: exit 1 and 128 are answers", () => {
    for (const status of [1, 128]) {
      const fake = runner([answer(status, ''), answer(0, 'yes')]);
      assert.equal(queriesBy(fake.run).query('/repo', ['rev-parse', 'HEAD']), undefined, String(status));
      assert.equal(fake.timeouts.length, 1, String(status));
    }
  });

  it('passes a timeout on to both asks, and reads an empty line as unknown', () => {
    const fake = runner([STOPPED, answer(0, 'log')]);
    assert.equal(queriesBy(fake.run).query('/repo', ['log'], 60_000), 'log');
    assert.deepEqual(fake.timeouts, [60_000, 60_000]);
    assert.equal(queriesBy(runner([answer(0, '  \n')]).run).queryLine('/repo', ['branch', '--show-current']), undefined);
  });
});

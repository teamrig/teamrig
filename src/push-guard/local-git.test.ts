import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GitRead } from '../core/git-run.ts';
import type { CommitLog, CommitRange } from './commit-size.ts';
import type { ConfigValue } from './invocations.ts';
import type { HelperChain } from './helper-chain.ts';
import { commitLogOnLocalDrives, helperChainOnLocalDrives, onLocalDrivesOnly } from './local-git.ts';
import type { RepoState } from './push.ts';

/** Repository state that answers every read and records the folder of each. */
class RecordingRepo implements RepoState {
  readonly reads: string[] = [];

  branch(dir: string): GitRead<string | undefined> {
    this.reads.push(`branch ${dir}`);
    return { ok: true, value: 'feat' };
  }

  head(dir: string): string | undefined {
    this.reads.push(`head ${dir}`);
    return 'abc1234';
  }

  pushTarget(dir: string, branch?: string): GitRead<string | undefined> {
    this.reads.push(`pushTarget ${dir} ${branch ?? ''}`);
    return { ok: true, value: 'origin/feat' };
  }

  config(dir: string, key: string): ConfigValue {
    this.reads.push(`config ${dir} ${key}`);
    return { kind: 'set', value: 'x' };
  }
}

/** A commit log that answers every range and records the folder of each. */
class RecordingLog implements CommitLog {
  readonly reads: string[] = [];

  between(dir: string, base: string, tip: string): CommitRange {
    this.reads.push(`between ${dir} ${base}..${tip}`);
    return { kind: 'listed', commits: [] };
  }
}

const SHARES = ['//host/share/w', '\\\\host\\share\\w', '\\\\?\\UNC\\host\\share\\w', '\\\\.\\pipe\\w'];

describe('onLocalDrivesOnly (T3339)', () => {
  it('reads git in a folder on this host\'s drives', () => {
    const repo = new RecordingRepo();
    const local = onLocalDrivesOnly(repo);
    assert.deepEqual(local.branch('C:/w'), { ok: true, value: 'feat' });
    assert.equal(local.head('C:/w'), 'abc1234');
    assert.deepEqual(local.pushTarget('C:/w', 'feat'), { ok: true, value: 'origin/feat' });
    assert.deepEqual(local.config('C:/w', 'push.default'), { kind: 'set', value: 'x' });
    assert.deepEqual(repo.reads, ['branch C:/w', 'head C:/w', 'pushTarget C:/w feat', 'config C:/w push.default']);
  });

  it('runs no git in a share or device folder, and reads each value there as unknown', () => {
    for (const dir of SHARES) {
      const repo = new RecordingRepo();
      const local = onLocalDrivesOnly(repo);
      // Unanswered, never "no branch" or "no upstream" (T3384): either would let a bare push there through.
      assert.equal(local.branch(dir).ok, false, dir);
      assert.equal(local.head(dir), undefined, dir);
      assert.equal(local.pushTarget(dir, 'feat').ok, false, dir);
      assert.deepEqual(local.config(dir, 'push.default'), { kind: 'unreadable', reason: 'the folder is off this host\'s drives, so git was not asked' }, dir);
      assert.deepEqual(repo.reads, [], dir);
    }
  });
});

describe('commitLogOnLocalDrives (T3339)', () => {
  it('reads the log on this host\'s drives, and runs no git in a share or device folder', () => {
    const log = new RecordingLog();
    const local = commitLogOnLocalDrives(log);
    assert.deepEqual(local.between('C:/w', 'main', 'HEAD'), { kind: 'listed', commits: [] });
    for (const dir of SHARES) {
      assert.deepEqual(local.between(dir, 'main', 'HEAD'), { kind: 'refused' }, dir);
    }
    assert.deepEqual(log.reads, ['between C:/w main..HEAD']);
  });
});

describe('helperChainOnLocalDrives (T5110)', () => {
  it('reads the helpers on this host\'s drives, and runs no git in a share or device folder, never reading none there', () => {
    const reads: string[] = [];
    const chain: HelperChain = {
      entries: (dir) => {
        reads.push(dir);
        return { ok: true, value: [{ key: 'credential.helper', value: 'manager' }] };
      },
    };
    const local = helperChainOnLocalDrives(chain);
    assert.deepEqual(local.entries('C:/w'), { ok: true, value: [{ key: 'credential.helper', value: 'manager' }] });
    for (const dir of SHARES) {
      assert.equal(local.entries(dir).ok, false, dir);
    }
    assert.deepEqual(reads, ['C:/w']);
  });
});

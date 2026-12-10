import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import type { GitRead } from '../core/git-run.ts';
import { hookSkips } from './hook-skips.ts';
import { findGitInvocations, type ConfigValue } from './invocations.ts';
import { evaluatePushes, type PushDecision, type RepoState } from './push.ts';
import type { ShellDialect } from './tokenizer.ts';

const CWD = resolve('/work/app');
const HOME = '/u';

/** A repository on branch `feature`, which pushes to `origin/feature`, with every config key unset. */
class FeatureRepo implements RepoState {
  branch(_dir: string): GitRead<string | undefined> {
    return { ok: true, value: 'feature' };
  }

  head(_dir: string): string | undefined {
    return undefined;
  }

  pushTarget(_dir: string, branch?: string): GitRead<string | undefined> {
    return { ok: true, value: `origin/${branch ?? 'feature'}` };
  }

  config(_dir: string, _key: string): ConfigValue {
    return { kind: 'unset' };
  }
}

/** Each skip a line runs, as `subcommand|what turns the hooks off`. */
function skips(command: string, dialect: ShellDialect): string[] {
  const found = findGitInvocations(command, { cwd: CWD, home: HOME, dialect, git: new FeatureRepo() });
  return hookSkips(found.invocations).map((skip) => `${skip.subcommand}|${skip.by}`);
}

function decision(command: string, dialect: ShellDialect): PushDecision {
  return evaluatePushes(command, { cwd: CWD, home: HOME, dialect, protectedBranches: ['main', 'master'], pushToProtected: 'ask', repo: new FeatureRepo() }).decision;
}

const DIALECTS: readonly ShellDialect[] = ['bash', 'powershell'];

describe('hookSkips: a --verify with a word only known when it runs among the options', () => {
  it('keeps the skip when the word stands before the --verify, a value included', () => {
    for (const dialect of DIALECTS) {
      for (const [command, expected] of [
        ['git commit --no-verify -m $v --verify', ['commit|--no-verify']],
        ['git commit --no-verify --message $v --verify', ['commit|--no-verify']],
        ['git commit --no-verify --message=$v --verify', ['commit|--no-verify']],
        ['git commit --no-verify $v --verify', ['commit|--no-verify']],
        ['git commit -nm $v --verify', ['commit|-n']],
        ['git commit --no-verify -m$v --verify', ['commit|--no-verify']],
      ] as const) {
        assert.deepEqual(skips(command, dialect), expected, `${dialect}: ${command}`);
      }
    }
  });

  it('keeps the skip when the word stands after the --verify, as it may undo it', () => {
    for (const dialect of DIALECTS) {
      assert.deepEqual(skips('git commit --no-verify --verify -m $v', dialect), ['commit|--no-verify'], dialect);
    }
  });

  it('keeps the skip behind a PowerShell property of a variable, which may be null', () => {
    assert.deepEqual(skips('git commit --no-verify -m $v.5 --verify', 'powershell'), ['commit|--no-verify']);
  });

  it('still trusts a --verify with every option word written out, or the word after --', () => {
    for (const dialect of DIALECTS) {
      for (const command of ['git commit --no-verify -m x --verify', 'git commit --no-verify --verify -- $v']) {
        assert.deepEqual(skips(command, dialect), [], `${dialect}: ${command}`);
      }
    }
  });

  it('doubts an unquoted value with no skip written, as the shell may split it into an option (T4163)', () => {
    for (const dialect of DIALECTS) {
      assert.deepEqual(skips('git commit -m $v', dialect), ['commit|$v'], dialect);
      assert.equal(hookSkips(findGitInvocations('git commit -m $v', { cwd: CWD, home: HOME, dialect, git: new FeatureRepo() }).invocations)[0]?.doubt, true, dialect);
    }
  });
});

describe('evaluatePushes: a dry run or help with a word only known when it runs among the options', () => {
  it('asks when the word stands before or after the softener, a value included', () => {
    for (const dialect of DIALECTS) {
      for (const command of [
        'git push origin main -o $v --dry-run',
        'git push origin main $v --dry-run',
        'git push -n $v origin main',
        'git push --dry-run $v origin main',
        'git push --help $v',
        'git send-pack --dry-run $v main',
      ]) {
        assert.equal(decision(command, dialect), 'ask', `${dialect}: ${command}`);
      }
    }
  });

  it('keeps a harder setting: a --no-force does not undo a force', () => {
    for (const dialect of DIALECTS) {
      assert.equal(decision('git push -f --no-force -o $v origin main', dialect), 'deny', dialect);
      assert.equal(decision('git push -f --no-force -o x origin main', dialect), 'ask', dialect);
    }
  });

  it('still allows a dry run with every option word written out, or the word after --', () => {
    for (const dialect of DIALECTS) {
      for (const command of ['git push origin main --dry-run', 'git push -n -- origin main $v', 'git send-pack --dry-run origin main']) {
        assert.equal(decision(command, dialect), 'allow', `${dialect}: ${command}`);
      }
    }
  });
});

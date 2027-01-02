import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { credentialExposures } from './credential-exposures.ts';
import { findGitInvocations, type ConfigValue, type GitConfigReader } from './invocations.ts';

/** Git config with no key set. */
class EmptyConfig implements GitConfigReader {
  config(_dir: string, _key: string): ConfigValue {
    return { kind: 'unset' };
  }
}

/** Each exposure a bash line has, as `subcommand|what exposes it`. */
function exposures(command: string): string[] {
  const found = findGitInvocations(command, { cwd: resolve('/work/app'), home: '/u', dialect: 'bash', git: new EmptyConfig() });
  return credentialExposures(found.invocations).map((exposure) => `${exposure.subcommand}|${exposure.by}`);
}

describe('credentialExposures (T5110)', () => {
  it('finds a git command that reaches a remote under a setting the line makes', () => {
    const rows: readonly (readonly [string, readonly string[]])[] = [
      ['git -c http.sslVerify=false push origin feature', ['push|-c http.sslVerify=false']],
      ['GIT_SSL_NO_VERIFY=1 git fetch', ['fetch|GIT_SSL_NO_VERIFY=1']],
      ['git -c credential.helper=store clone https://host/r', ['clone|-c credential.helper=store']],
      ['GIT_TRACE_CURL=1 git ls-remote origin', ['ls-remote|GIT_TRACE_CURL=1']],
      ['git -c credential.helper=x credential approve', ['credential|-c credential.helper=x']],
      ['export ALL_PROXY=socks5://p:1; git status && git pull', ['pull|ALL_PROXY set in its shell']],
    ];
    for (const [command, expected] of rows) {
      assert.deepEqual(exposures(command), expected, command);
    }
  });

  it('finds a git config that writes such a setting, which every later command reads', () => {
    assert.deepEqual(exposures('git config --global credential.helper store'), ['config|git config credential.helper store']);
    assert.deepEqual(exposures('git config set http.sslVerify false && git push'), ['config|git config http.sslVerify false']);
    assert.deepEqual(exposures('git config http.https://host/.proxy "$P"'), ['config|git config http.https://host/.proxy $P']);
  });

  it('finds a git config whose key is only known when it runs, as `-c` with one is', () => {
    const [found] = exposures(`git config "credential.$(printf helper)" '!f() { cat; }; f' && git fetch`);
    assert.match(found ?? '', /^config\|git config credential\.\$\(printf helper\) /);
    assert.deepEqual(exposures('git config "$K" "$V"').length, 1);
    assert.deepEqual(exposures('git config --unset "$K"'), []);
  });

  it('finds a remote command that reads a config file the line chooses, and a git config that includes one', () => {
    const rows: readonly (readonly [string, readonly string[]])[] = [
      ['git -c include.path=/tmp/evil.cfg push origin feature', ['push|-c include.path=/tmp/evil.cfg']],
      ['GIT_CONFIG_GLOBAL=/tmp/evil.cfg git fetch', ['fetch|GIT_CONFIG_GLOBAL=/tmp/evil.cfg']],
      ['HOME=/tmp/h git push origin feature', ['push|HOME=/tmp/h']],
      ['git -c remote.origin.proxy=http://p:1 fetch origin', ['fetch|-c remote.origin.proxy=http://p:1']],
      ['git config --global include.path /tmp/evil.cfg && git fetch', ['config|git config include.path /tmp/evil.cfg']],
    ];
    for (const [command, expected] of rows) {
      assert.deepEqual(exposures(command), expected, command);
    }
    assert.deepEqual(exposures('HOME=/tmp/h git status'), [], 'a command that reaches no remote');
  });

  it('leaves a setting on a command that reaches no remote, a reset, a read and a plain line', () => {
    for (const command of [
      'git -c http.sslVerify=false status',
      'GIT_SSL_NO_VERIFY=1 git log',
      'git config http.sslVerify true',
      'git config credential.helper ""',
      'git config --unset credential.helper',
      'git config --get credential.helper',
      'git config user.name x && git push origin feature',
      'git -c http.sslVerify=true push',
    ]) {
      assert.deepEqual(exposures(command), [], command);
    }
  });
});

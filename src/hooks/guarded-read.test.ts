import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { guardedPlaceOf, type GuardedReadEnv } from './guarded-read.ts';

/** Paths as they are: no link, every one there. */
const ENV: GuardedReadEnv = {
  cwd: '/work/app',
  platform: 'linux',
  canonical: async (path) => path,
  places: [{ folder: '/kit', entries: ['versions'], what: 'the teamrig install', writer: 'its install writes it' }],
  configPath: '/kit/teams/app/config.json',
};

describe('guardedPlaceOf', () => {
  it('names the place of each file the guards keep a shell line from naming', async () => {
    const places: Record<string, string> = {
      '/kit/versions/1.0.0/README.md': 'the teamrig install',
      '/kit/teams/app/exec/audit.jsonl': "a team's exec log",
      '/kit/teams/app/config.json': "a team's config",
      '/kit/teams/app/state/owner-acts.jsonl': "a team's owner proofs",
      '/kit/teams/app/state/owner-proof-nonces.json': "a team's owner proofs",
      '/kit/teams/app/state/owner-proof-enrolment.json': "a team's owner proofs",
      '/kit/teams/app/terminal-hosts/one/run.json': "a team's copies of its pinned terminal hosts",
      '/work/app/.git/local-ci/push.json': "the trees' pass records",
    };
    for (const [path, what] of Object.entries(places)) {
      assert.equal(await guardedPlaceOf(path, ENV), what, path);
    }
  });

  it('names no place for a file outside them, beside one or named like one', async () => {
    for (const path of [
      '/u/.ssh/id_ed25519',
      '/kit/teams/app/tasks/T1.md',
      '/kit/teams/app/config.json.bak',
      '/kit/teams/app/state/events.jsonl',
      '/work/app/owner-acts.jsonl',
      '/work/app/my-local-ci/x.json',
    ]) {
      assert.equal(await guardedPlaceOf(path, ENV), undefined, path);
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_GITHUB } from '../config/defaults.ts';
import { automodeCodeHostOf } from './automode-code-host.ts';

describe('the code host the auto-mode lines name', () => {
  it("is GitHub, with the team's github.repos and gh's own login as the one never used", () => {
    const host = automodeCodeHostOf({ github: { ...DEFAULT_GITHUB, repos: ['acme/app', 'acme/site'] } });
    assert.deepEqual(host, { name: 'GitHub', reposKey: 'github.repos', machineLogin: "this machine's gh login", repos: ['acme/app', 'acme/site'] });
  });

  it('names no repository for a team with none', () => {
    assert.deepEqual(automodeCodeHostOf({ github: DEFAULT_GITHUB }).repos, []);
  });
});

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { moveScopeOf, skillPrefixesOf, type ScopeTeam } from './move-scope.ts';

function team(name: string, sessions: readonly string[], sharedPrefix: string, repos: Record<string, { mainCheckout: string }> = {}): ScopeTeam {
  return { team: name, folder: resolve('/teams', name), config: { sessions, skills: { sharedPrefix }, delivery: { repos } } };
}

describe('skillPrefixesOf', () => {
  it("gives each session's area and each shared prefix once, each with the dash a skill's name puts after it", () => {
    assert.deepEqual(skillPrefixesOf([team('core', ['lead', 'dev'], 'team'), team('web', ['dev', 'ui'], 'team')]), ['lead-', 'dev-', 'team-', 'ui-']);
  });
});

describe('moveScopeOf', () => {
  it("holds the person's home, the teams' projects by name and their skills' prefixes", () => {
    const scope = moveScopeOf(resolve('/home/me'), [team('core', ['lead'], 'team', { api: { mainCheckout: '../../src/api' } })]);
    assert.equal(scope.userHome, resolve('/home/me'));
    assert.deepEqual([...scope.projects], [['api', resolve('/teams/core', '../../src/api')]]);
    assert.deepEqual(scope.skillPrefixes, ['lead-', 'team-']);
  });
});

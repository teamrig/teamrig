import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_GITHUB } from '../config/defaults.ts';
import { atCreateSetupOf, issueAssigneesOf } from './issue-assignees.ts';

describe('the issue assignees of a team', () => {
  it('map each session to its login and keep the design assignees in their order', () => {
    const who = issueAssigneesOf({ github: { ...DEFAULT_GITHUB, owners: { 'Dev-Login': 'dev', 'lead-login': 'lead' }, designAssignees: ['owner-b', 'owner-a'] } });
    assert.deepEqual([...who.logins], [
      ['dev', 'Dev-Login'],
      ['lead', 'lead-login'],
    ]);
    assert.deepEqual(who.design, ['owner-b', 'owner-a']);
  });

  it('are empty for a team that names no logins', () => {
    const who = issueAssigneesOf({ github: DEFAULT_GITHUB });
    assert.equal(who.logins.size, 0);
    assert.deepEqual(who.design, []);
  });
});

describe('what a new issue is assigned and typed from', () => {
  it("takes the team's assignees and its issue fields settings (T3349)", () => {
    const fields = { ...DEFAULT_GITHUB.fields, push: true };
    const setup = atCreateSetupOf({ github: { ...DEFAULT_GITHUB, owners: { 'dev-login': 'dev' }, designAssignees: ['owner-a'], fields } });
    assert.deepEqual([...setup.assignees.logins], [['dev', 'dev-login']]);
    assert.deepEqual(setup.assignees.design, ['owner-a']);
    assert.deepEqual(setup.fields, fields);
  });
});

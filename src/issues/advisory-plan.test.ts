import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { outsideText } from '../outside-text/outside-text.ts';
import { planCollaborators } from './advisory-plan.ts';
import type { OpenAdvisory } from './advisories.ts';

function advisory(id: string, users: readonly string[], teams: readonly string[] = []): OpenAdvisory {
  return { id, summary: outsideText(`Report ${id}`), state: 'triage', collaborators: { users, teams } };
}

describe('planCollaborators (T7373)', () => {
  const bare = advisory('GHSA-aaaa-aaaa-aaaa', ['ann'], ['core']);
  const held = advisory('GHSA-bbbb-bbbb-bbbb', ['Dave', 'ann']);

  it('adds the login to each advisory lacking it, keeping every other user and team, and leaves the rest', () => {
    const plan = planCollaborators([bare, held], { kind: 'add', login: 'dave' });
    assert.deepEqual(plan.writes, [{ advisory: bare, collaborators: { users: ['ann', 'dave'], teams: ['core'] } }]);
    assert.deepEqual(plan.unchanged, [held]);
  });

  it('takes the login off each advisory holding it, case aside, keeping the others, and leaves the rest', () => {
    const plan = planCollaborators([bare, held], { kind: 'remove', login: 'DAVE' });
    assert.deepEqual(plan.writes, [{ advisory: held, collaborators: { users: ['ann'], teams: [] } }]);
    assert.deepEqual(plan.unchanged, [bare]);
  });

  it('plans nothing for no advisory', () => {
    assert.deepEqual(planCollaborators([], { kind: 'add', login: 'dave' }), { writes: [], unchanged: [] });
  });
});

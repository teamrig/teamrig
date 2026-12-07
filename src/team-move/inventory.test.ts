import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, win32 } from 'node:path';
import { teamPaths, type PathOverrides } from '../core/home.ts';
import { sideOf, teamInventory, TEAM_FILES, type InventoryEntry } from './inventory.ts';

const KIT = join('/', 'kit');
const HOME = join(KIT, 'teams', 'app');
const STATE = join(HOME, 'state');
const HOST_SKILLS = join('/', 'cfg', 'skills');
const DELIVERY = join(STATE, 'deploys');

function inventoryOf(overrides: PathOverrides = {}): readonly InventoryEntry[] {
  return teamInventory(teamPaths(KIT, 'app', HOST_SKILLS, overrides), { deliveryDir: DELIVERY });
}

describe('teamInventory and sideOf', () => {
  it('puts the register, inboxes, notes, handovers and task folders on the team side', () => {
    const inventory = inventoryOf();
    for (const file of [
      join(HOME, 'config.json'),
      join(HOME, 'rules.md'),
      join(STATE, 'events.jsonl'),
      join(STATE, 'snapshot.jsonl'),
      join(STATE, 'archive', 'events-000001.jsonl'),
      join(STATE, 'inbox', 'lead.jsonl'),
      join(HOME, 'notes', 'lead', 'board.md'),
      join(HOME, 'handover', 'lead.md'),
      join(HOME, 'tasks', 'T1', 'design.md'),
      join(HOME, 'cases', 'C1-a-stale-lock.md'),
      join(STATE, 'meetings.jsonl'),
      join(STATE, 'prompt-answers.jsonl'),
      join(STATE, 'seen', 'lead.json'),
      join(STATE, 'connectors', 'tracker', 'claims.json'),
      join(HOST_SKILLS, 'lead-notes', 'SKILL.md'),
    ]) {
      assert.equal(sideOf(inventory, file), 'team', file);
    }
  });

  it('keeps locks, meters, session records, turn logs, backups, audits, published documents and the run queue on the machine', () => {
    const inventory = inventoryOf();
    for (const file of [
      join(STATE, 'events.lock'),
      join(STATE, 'documents', 'tasks.json'),
      join(STATE, 'documents', 'index.json'),
      join(STATE, 'publisher.lock'),
      join(STATE, 'usage', 'lead.json'),
      join(STATE, 'usage', 'meter-log.jsonl'),
      join(STATE, 'sessions', 'lead.json'),
      join(STATE, 'turn-log', 'lead', '2026-11-28T12.jsonl'),
      join(HOME, 'backups', 'config-1.json'),
      join(HOME, 'exec', 'audit.jsonl'),
      join(HOME, 'exec', 'out', 'R1-run.log'),
      join(STATE, 'line-front.json'),
      join(DELIVERY, 'detached', 'one.log'),
    ]) {
      assert.equal(sideOf(inventory, file), 'machine', file);
    }
  });

  it('marks the secret incident log private', () => {
    assert.equal(sideOf(inventoryOf(), join(STATE, 'secret-incidents.jsonl')), 'private');
  });

  it('lets the longest entry win: the budget logs inside the machine usage folder are the team s', () => {
    const inventory = inventoryOf();
    assert.equal(sideOf(inventory, join(STATE, 'usage', 'lifts.jsonl')), 'team');
    assert.equal(sideOf(inventory, join(STATE, 'usage', 'cuts.jsonl')), 'team');
    assert.equal(sideOf(inventory, join(STATE, 'usage', 'bursts.jsonl')), 'team');
  });

  it('follows a moved inbox and handover outside the team home', () => {
    const inventory = inventoryOf({ inbox: join('/', 'shared', 'inbox'), handover: join('/', 'shared', 'handover') });
    assert.equal(sideOf(inventory, join('/', 'shared', 'inbox', 'lead.jsonl')), 'team');
    assert.equal(sideOf(inventory, join('/', 'shared', 'handover', 'lead.md')), 'team');
    assert.equal(sideOf(inventory, join(STATE, 'inbox', 'lead.jsonl')), 'unknown');
  });

  it('answers unknown for a file no entry declares, and for a name that only starts like a folder', () => {
    const inventory = inventoryOf();
    assert.equal(sideOf(inventory, join(STATE, 'stray.json')), 'unknown');
    assert.equal(sideOf(inventory, join(HOME, 'notes-old', 'a.md')), 'unknown');
    assert.equal(sideOf(inventory, join(STATE, 'events.jsonl', 'inside')), 'unknown');
    assert.equal(sideOf(inventory, join('/', 'elsewhere', 'a.md')), 'unknown');
  });

  it('holds the Windows rules: case-blind names and either slash', () => {
    const inventory = [
      { path: 'C:\\kit\\teams\\app\\notes', kind: TEAM_FILES.notes },
      { path: 'C:\\kit\\teams\\app\\state\\events.lock', kind: TEAM_FILES.eventsLock },
    ];
    assert.equal(sideOf(inventory, 'c:\\KIT\\Teams\\app\\NOTES\\lead\\board.md', win32), 'team');
    assert.equal(sideOf(inventory, 'C:/kit/teams/app/state/EVENTS.LOCK', win32), 'machine');
    assert.equal(sideOf(inventory, 'D:\\kit\\teams\\app\\notes\\a.md', win32), 'unknown');
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_VERSION, type RegisterEvent, type TaskFields } from '../register/events.ts';
import { JsonlEventLog } from '../register/store.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { registerTaskOf } from './register-task.ts';

const EVENTS = 'state/register/events.jsonl';

const fields = (owner: string): TaskFields => ({
  title: 'Ship it',
  description: null,
  owner,
  source: 'lead',
  ref: null,
  priority: 2,
  due: null,
  goals: [],
  noGoal: false,
  week: null,
  after: [],
  size: null,
  type: null,
  critical: false,
  pin: null,
  exempt: null,
  workClass: null,
  prepares: null,
  level: null,
  designFile: null,
});

function create(id: string, owner: string): RegisterEvent {
  return { v: EVENT_VERSION, type: 'create', id, at: '2030-01-08T10:00:00.000Z', by: 'lead', task: fields(owner) };
}

describe('registerTaskOf', () => {
  it('reads the task the register holds, and undefined for one it lacks', async () => {
    const files = new MemoryFiles();
    await new JsonlEventLog(files, EVENTS).append([create('T1', 'alpha')]);
    const taskOf = registerTaskOf(files, EVENTS);
    assert.equal((await taskOf('T1'))?.owner, 'alpha');
    assert.equal(await taskOf('T2'), undefined);
  });

  it('reads the register again at each call, seeing a task written after the first read', async () => {
    const files = new MemoryFiles();
    const taskOf = registerTaskOf(files, EVENTS);
    assert.equal(await taskOf('T1'), undefined);
    await new JsonlEventLog(files, EVENTS).append([create('T1', 'bravo')]);
    assert.equal((await taskOf('T1'))?.owner, 'bravo');
  });
});

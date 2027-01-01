import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { blocksWrites, gateOf } from './gates.ts';

describe('gateOf', () => {
  it("names the host's CPU ceiling a resource change, as the queue keys beside it, and not the AI CLIs' hosts (T8427)", () => {
    assert.deepEqual(['host.cpuMaxPct', 'host', 'delivery.queue.heavyIdleCpuPct'].map(gateOf), ['resource changes', 'resource changes', 'resource changes']);
    assert.notEqual(gateOf('hosts'), 'resource changes');
  });
});

describe('blocksWrites', () => {
  const blocks = (path: string): boolean => blocksWrites({ path, message: 'bad' });

  it('stops writes on a problem with a key that grants, guards or takes away what a session may do', () => {
    assert.deepEqual(
      ['pushGuard.protectedBranches', 'permissions.allow', 'open.restriction.sessions.alpha', 'register.secretPatterns[2]', 'alerts'].map(blocks),
      [true, true, true, true, true],
    );
  });

  it('lets writes through a problem with a budget, resource or ungated key, read on its default (#3768)', () => {
    assert.deepEqual(
      ['open.headroom.closeIdleMinutes', 'delivery.queue.memoryFloorMb', 'budget.weekPct', 'messages.maxLines', 'register.priorities[2].name', ''].map(blocks),
      [false, false, false, false, false, false],
    );
  });
});

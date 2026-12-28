import { describe } from 'node:test';
import { MemoryRecallIndex } from './memory-recall-index.ts';
import { itIsARecallIndex } from './recall-contract.ts';

describe('the recall index held in memory', () => {
  itIsARecallIndex((world) => new MemoryRecallIndex(world));
});

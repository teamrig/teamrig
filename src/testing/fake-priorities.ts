import { constants } from 'node:os';
import type { Priorities } from '../core/priority.ts';

/** Priorities held in a map, each `set` recorded; `failing` makes a read or a set throw as the system does. */
export class FakePriorities implements Priorities {
  readonly sets: Array<readonly [number, number]> = [];
  failing: 'of' | 'set' | undefined;
  private readonly held: Map<number, number>;

  constructor(held: Map<number, number>) {
    this.held = held;
  }

  of(pid: number): number {
    if (this.failing === 'of') {
      throw new Error('ESRCH: no such process');
    }
    return this.held.get(pid) ?? constants.priority.PRIORITY_NORMAL;
  }

  set(pid: number, priority: number): void {
    if (this.failing === 'set') {
      throw new Error('EACCES: permission denied');
    }
    this.sets.push([pid, priority]);
    this.held.set(pid, priority);
  }
}

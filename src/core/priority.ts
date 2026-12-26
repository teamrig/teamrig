import { constants, getPriority, setPriority } from 'node:os';

/** Reads and sets a process's CPU priority on Node's scale (`os.getPriority`): a higher number yields the CPU to a lower one. */
export interface Priorities {
  of(pid: number): number;
  set(pid: number, priority: number): void;
}

/** The host's priorities, through Node's `os.getPriority` and `os.setPriority`. */
export const NODE_PRIORITIES: Priorities = {
  of: (pid) => getPriority(pid),
  set: (pid, priority) => setPriority(pid, priority),
};

/**
 * A queued step's priority: below normal (Windows' class of that name, nice 10 on POSIX), so the owner's terminal and
 * apps win the CPU while it runs and it takes what they leave (T1512). The processes it starts inherit it.
 */
export const STEP_PRIORITY = constants.priority.PRIORITY_BELOW_NORMAL;

/**
 * Lowers a step just started to `STEP_PRIORITY`, never raising one that runs lower already (started under `nice`, or
 * by a step that is). A step that ended before it is lowered has nothing left to lower, and one the system will not
 * lower runs on at the priority it started with, as every step did before: neither is worth failing the step for.
 */
export function lowerStep(priorities: Priorities, pid: number): void {
  try {
    if (priorities.of(pid) < STEP_PRIORITY) {
      priorities.set(pid, STEP_PRIORITY);
    }
  } catch {
    // The step runs on at the priority it started with.
  }
}

/**
 * Raises a program just started to normal priority when it inherited a lower one from its step: for a short program the
 * step cannot go on without, such as the read of a saved key, which below normal gets no CPU on a busy host and is
 * stopped at its time limit (T7857). One the system will not raise runs on at the priority it started with.
 */
export function raiseToNormal(priorities: Priorities, pid: number): void {
  try {
    if (priorities.of(pid) > constants.priority.PRIORITY_NORMAL) {
      priorities.set(pid, constants.priority.PRIORITY_NORMAL);
    }
  } catch {
    // The program runs on at the priority it started with.
  }
}

/**
 * Runs `work`, which starts a program and waits for its end (`spawnSync`), with this process at normal priority when it
 * runs lower, then puts its own priority back: the program inherits the priority it is started at, and one already
 * waited on cannot be raised. For a short program with a time limit, such as a git read, which a queued step's
 * below-normal priority starves on a full CPU until the limit stops it (T7966). Where the system will not raise it, as
 * POSIX without privilege, `work` runs at the priority this process has.
 */
export function atNormalPriority<T>(work: () => T, priorities: Priorities = NODE_PRIORITIES, pid: number = process.pid): T {
  const own = loweredPriorityOf(priorities, pid);
  if (own === undefined) {
    return work();
  }
  raiseToNormal(priorities, pid);
  try {
    return work();
  } finally {
    lowerBack(priorities, pid, own);
  }
}

/** The process's priority when it is below normal; undefined at normal or above, or when the system will not say. */
function loweredPriorityOf(priorities: Priorities, pid: number): number | undefined {
  try {
    const own = priorities.of(pid);
    return own > constants.priority.PRIORITY_NORMAL ? own : undefined;
  } catch {
    return undefined;
  }
}

/** Puts a raised process back to `own`; one the system never raised is there already. */
function lowerBack(priorities: Priorities, pid: number, own: number): void {
  try {
    if (priorities.of(pid) !== own) {
      priorities.set(pid, own);
    }
  } catch {
    // The process runs on at normal: a priority it cannot put back is not worth failing its work for.
  }
}

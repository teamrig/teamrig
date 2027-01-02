import type { HostMemory } from '../delivery/memory.ts';
import type { SessionProcesses } from '../open/session-processes.ts';
import type { CliRuntime } from './runtime.ts';

/** `list`, its first answer given again to every later call; one that failed or told nothing is asked anew. */
function listedOnce<Rows>(list: () => Promise<Rows | undefined>): () => Promise<Rows | undefined> {
  let kept: Promise<Rows | undefined> | undefined;
  const ask = async (): Promise<Rows | undefined> => {
    let rows: Rows | undefined;
    try {
      rows = await list();
    } finally {
      if (rows === undefined) {
        kept = undefined;
      }
    }
    return rows;
  };
  return () => (kept ??= ask());
}

function memoryOf(memory: HostMemory): HostMemory {
  return {
    freeMb: () => memory.freeMb(),
    totalMb: () => memory.totalMb(),
    processes: listedOnce(() => memory.processes()),
    commit: () => memory.commit(),
    holders: () => memory.holders(),
    processesWithHolders: () => memory.processesWithHolders(),
    watch: (root, intervalMs) => memory.watch(root, intervalMs),
  };
}

function sessionProcessesOf(processes: SessionProcesses): SessionProcesses {
  return {
    parentPid: processes.parentPid,
    alive: (pid) => processes.alive(pid),
    describe: (pid) => processes.describe(pid),
    children: (pid) => processes.children(pid),
    lineage: (pid) => processes.lineage(pid),
    lineageLookup: (pid) => processes.lineageLookup(pid),
    list: listedOnce(() => processes.list()),
    end: (pid, how) => processes.end(pid, how),
    feed: (request) => processes.feed(request),
  };
}

/**
 * `runtime` for one short pass over a team's sessions, in which each whole list of the host's processes (by memory,
 * `memory.processes`, and by command line, `sessionProcesses.list`) is made at most once however many readers ask:
 * on Windows each is a PowerShell start, and an idle pass's readers asked for up to five a minute (T8042). A look at
 * one process stays fresh, as does the commit charge. Never keep it past the pass: its lists do not age.
 */
export function onePassRuntime(runtime: CliRuntime): CliRuntime {
  return { ...runtime, memory: memoryOf(runtime.memory), sessionProcesses: sessionProcessesOf(runtime.sessionProcesses) };
}

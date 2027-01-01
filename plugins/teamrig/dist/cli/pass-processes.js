/** `list`, its first answer given again to every later call; one that failed or told nothing is asked anew. */
function listedOnce(list) {
    let kept;
    const ask = async () => {
        let rows;
        try {
            rows = await list();
        }
        finally {
            if (rows === undefined) {
                kept = undefined;
            }
        }
        return rows;
    };
    return () => (kept ??= ask());
}
function memoryOf(memory) {
    return {
        freeMb: () => memory.freeMb(),
        totalMb: () => memory.totalMb(),
        processes: listedOnce(() => memory.processes()),
        commit: () => memory.commit(),
        holders: () => memory.holders(),
        watch: (root, intervalMs) => memory.watch(root, intervalMs),
    };
}
function sessionProcessesOf(processes) {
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
export function onePassRuntime(runtime) {
    return { ...runtime, memory: memoryOf(runtime.memory), sessionProcesses: sessionProcessesOf(runtime.sessionProcesses) };
}

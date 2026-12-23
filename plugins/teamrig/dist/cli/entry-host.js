/**
 * The parts the CLI entry (`main.ts`) routes a run through, built here and not in the entry so their specs run
 * in-process: the entry's own specs run it as a child, where a served hook's ask is never reached and its closures went
 * uncounted by the coverage gate, as the guard entry's did (T6851). The entry holds only wiring.
 */
export function nodeEntryParts(deps) {
    const own = deps.process;
    return {
        isServed: deps.isServed,
        readStdin: () => deps.text(own.stdin),
        // The hook's own process is the caller the service runs the hook for, so its values are sent.
        ask: (argv, stdin) => deps.askServe(argv, stdin, { env: own.env, cwd: own.cwd(), callerPid: own.pid, parentPid: own.ppid, userHome: deps.homedir() }),
        runCli: async (argv, readStdin) => {
            const cli = await deps.loadCli();
            return cli.runWithNode(argv, { out: deps.out, script: deps.script, readStdin });
        },
        write: (answer) => {
            own.stdout.write(answer);
        },
        writeError: (answer) => {
            own.stderr.write(answer);
        },
    };
}

/**
 * The host the guard entry runs its guard on (T1818), built here and not in the entry so its specs run in-process: the
 * entry's own specs run it as a child, where a host too loaded to answer in time ends the run at the limit before the
 * answer's writes, and those writes went uncounted by the coverage gate (T6851). Writes are synchronous: the runner may
 * end the process right after one.
 */
export function nodeGuardHost(deps) {
    const own = deps.process;
    return {
        onFatal: (listener) => {
            own.on('uncaughtException', listener);
            own.on('unhandledRejection', listener);
        },
        startLimit: (ms, fire) => {
            const timer = deps.setTimeout(fire, ms);
            return { release: () => timer.unref() };
        },
        now: () => deps.clock.now(),
        write: (text) => deps.writeSync(1, text),
        writeError: (text) => deps.writeSync(2, text),
        exit: (code) => own.exit(code),
        setExitCode: (code) => {
            own.exitCode = code;
        },
        readStdin: () => deps.text(own.stdin),
        askServe: async (argv, stdin) => {
            const client = await deps.loadClient();
            return client.nodeAskServe(argv, stdin, { env: own.env, cwd: own.cwd(), callerPid: own.pid, parentPid: own.ppid, userHome: deps.homedir() });
        },
    };
}

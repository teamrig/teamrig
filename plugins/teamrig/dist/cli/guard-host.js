import { writeWhole } from "../kit/launcher.js";
/**
 * The host the guard entry runs its guard on (T1818), built here and not in the entry so its specs run in-process: the
 * entry's own specs run it as a child, where a host too loaded to answer in time ends the run at the limit before the
 * answer's writes, and those writes went uncounted by the coverage gate (T6851). Writes are synchronous: the runner may
 * end the process right after one. Once any of an answer is out, a block is exit 2 alone: a reply after it would leave
 * two texts, which a host does not read as one answer.
 */
export function nodeGuardHost(deps) {
    const own = deps.process;
    let answered = false;
    const writeAnswer = (fd, bytes, offset) => {
        const written = deps.writeSync(fd, bytes, offset);
        answered ||= written > 0;
        return written;
    };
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
        write: (text) => writeWhole(writeAnswer, 1, text),
        writeError: (text) => writeWhole(deps.writeSync, 2, text),
        blockReply: (argv, event, reason) => (answered ? undefined : deps.blockReply(argv, event, reason)),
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

/** Runs `argv` through the service when it answers, else through the CLI here; resolves with the run's exit code. */
export async function routeEntry(argv, parts) {
    if (!parts.isServed(argv)) {
        return parts.runCli(argv, parts.readStdin);
    }
    // stdin is read once: the ask and a run here after its fallback share the one read.
    let stdinRead;
    const readStdin = () => (stdinRead ??= parts.readStdin());
    const asked = await askOrFallback(argv, readStdin, parts.ask);
    if (asked.kind === 'fallback') {
        return parts.runCli(argv, readStdin);
    }
    if (asked.stdout !== '') {
        parts.write(asked.stdout);
    }
    if (asked.stderr !== '') {
        parts.writeError(asked.stderr);
    }
    return asked.exitCode;
}
/** The ask's result, with a throw (stdin unreadable, the client failing) taken as a fallback the CLI then meets anew. */
async function askOrFallback(argv, readStdin, ask) {
    try {
        return await ask(argv, await readStdin());
    }
    catch {
        return { kind: 'fallback', reason: 'unreachable' };
    }
}

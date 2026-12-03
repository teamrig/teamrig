/**
 * Runs `run` in a pseudo-terminal joined to `terminal` until it ends, and answers how it ended. Throws as the starter
 * does when the program cannot start, the terminal left as it was.
 */
export async function passThrough(starter, terminal, run) {
    const child = starter.start({ ...run, size: terminal.size() });
    terminal.setRaw(true);
    const stops = [];
    try {
        child.onData((data) => terminal.write(data));
        stops.push(terminal.onInput((data) => child.write(data)));
        stops.push(terminal.onResize(() => child.resize(terminal.size())));
        return await child.ended;
    }
    finally {
        for (const stop of stops) {
            stop();
        }
        terminal.setRaw(false);
    }
}

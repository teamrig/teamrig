function outcomeOf(start) {
    switch (start.kind) {
        case 'ready':
            return 'ready';
        case 'credential-refused':
            return 'ended';
        case 'conflict':
        case 'credential-missing':
        case 'credential-locked':
            return 'waits';
    }
}
function lineOf(id, start) {
    switch (start.kind) {
        case 'ready':
            return undefined;
        case 'conflict':
            return `chat connector ${id}: another reader holds its credential (${start.reason}); it may have leaked, so it waits until that is settled`;
        case 'credential-missing':
            return `chat connector ${id}: its credential ${start.name} is not saved yet; it waits and reads it again at the next start`;
        case 'credential-locked':
            return `chat connector ${id}: its credential store is locked (${start.reason}); it waits and reads it again at the next start`;
        case 'credential-refused':
            return `chat connector ${id}: the app refused its credential (${start.reason}); it sends nothing until the owner replaces it`;
    }
}
/** Starts each of `connectors`; one that throws waits, as its credential was not read. */
export async function startChats(connectors) {
    const ready = {};
    const outcomes = {};
    const lines = [];
    for (const [id, port] of Object.entries(connectors)) {
        let start;
        try {
            start = await port.start();
        }
        catch (error) {
            start = { kind: 'credential-locked', reason: error instanceof Error ? error.message : String(error) };
        }
        outcomes[id] = outcomeOf(start);
        if (start.kind === 'ready') {
            ready[id] = port;
        }
        const line = lineOf(id, start);
        if (line !== undefined) {
            lines.push(line);
        }
    }
    return { ready, outcomes, lines };
}

import { createInterface } from 'node:readline';
/**
 * Reads the next line a person types on `input`, then lets go of it, so the process can still end; end of input (Ctrl-D,
 * a closed pipe) reads as undefined, which a question takes as no answer.
 */
export function nodeLineReader(input) {
    return () => new Promise((resolve) => {
        const lines = createInterface({ input, terminal: false });
        let read;
        lines.once('line', (line) => {
            read = line;
            lines.close();
        });
        lines.once('close', () => resolve(read));
    });
}

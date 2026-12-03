/** The size a terminal is taken to have when its stream does not say, as most terminals open. */
export const FALLBACK_SIZE = { cols: 80, rows: 24 };
/** A whole number of cells over 0, else undefined. */
function cellsOf(value) {
    return value !== undefined && Number.isInteger(value) && value > 0 ? value : undefined;
}
/** The terminal on `input` and `output`; raw mode is set only where the input is a terminal. */
export function nodeHostTerminal(input, output) {
    return {
        size: () => ({ cols: cellsOf(output.columns) ?? FALLBACK_SIZE.cols, rows: cellsOf(output.rows) ?? FALLBACK_SIZE.rows }),
        onInput: (listener) => {
            input.setEncoding('utf8');
            input.on('data', listener);
            input.resume();
            return () => {
                input.off('data', listener);
                // Paused again, so a stdin read for the pass-through alone does not hold the process open after it.
                input.pause();
            };
        },
        onResize: (listener) => {
            output.on('resize', listener);
            return () => output.off('resize', listener);
        },
        write: (data) => {
            output.write(data);
        },
        setRaw: (isRaw) => {
            if (input.isTTY === true && input.setRawMode !== undefined) {
                input.setRawMode(isRaw);
            }
        },
    };
}

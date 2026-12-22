import { readLines } from "../budget/cursor.js";
import { HOOKLESS_TAIL_BYTES, lastReplyAt } from "./hookless.js";
/**
 * The main thread's last reply in the end of a transcript (`HOOKLESS_TAIL_BYTES`), in epoch ms; undefined with no
 * file or no reply there. Both readers of a tab's hooks use it: the Stop hooks' team check (hook-hookless.ts) and the
 * status line's own segment (hooks-off.ts).
 */
export async function replyAtEnd(bytes, reader, path) {
    const size = await bytes.size(path);
    if (size === undefined) {
        return undefined;
    }
    const offset = Math.max(0, size - HOOKLESS_TAIL_BYTES);
    const { lines } = await readLines(bytes, path, offset, size, HOOKLESS_TAIL_BYTES);
    // A read from inside the file starts mid-line.
    return lastReplyAt(reader, offset === 0 ? lines : lines.slice(1));
}

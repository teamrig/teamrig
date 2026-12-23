import { isRecord } from "../core/guards.js";
import { parseHookEnvList } from "./hook-env.js";
/** The file's text: one JSON line. */
export function hookKeyFileText(file) {
    return `${JSON.stringify({ key: file.key, env: { names: file.env.names, prefix: file.env.prefix, foldCase: file.env.foldCase } })}\n`;
}
/**
 * The file the text holds; undefined for a torn or hand-edited file, or one an older start wrote with the key alone,
 * so the client runs the hook in its own process and sends nothing.
 */
export function parseHookKeyFile(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return undefined;
    }
    if (!isRecord(value)) {
        return undefined;
    }
    const { key, env: envValue } = value;
    const env = parseHookEnvList(envValue);
    if (typeof key !== 'string' || key === '' || env === undefined) {
        return undefined;
    }
    return { key, env };
}

import { join } from 'node:path';
import { isStringArray, stringField } from "../core/guards.js";
import { parseObject, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
/** The format of a wake prompt file; a file in another format reads as no wake prompt. */
export const WAKE_PROMPT_FORMAT = 1;
/** The format of a file of the asks a wake took; a file in another format reads as none. */
export const TAKEN_ASKS_FORMAT = 1;
/** A taken asks file's content; undefined when it is damaged or from another format. */
export function parseTakenAsks(text) {
    const record = parseObject(text.trim());
    if (record === undefined || record[VERSION_FIELD] !== TAKEN_ASKS_FORMAT) {
        return undefined;
    }
    const tab = stringField(record, 'tab');
    const asks = record['asks'];
    return tab === undefined || !isStringArray(asks) ? undefined : { tab, asks };
}
export function formatTakenAsks(taken) {
    return toJsonlLine({ [VERSION_FIELD]: TAKEN_ASKS_FORMAT, tab: taken.tab, asks: taken.asks });
}
/** A wake prompt file's content; undefined when it is damaged or from another format. */
export function parseWakePrompt(text) {
    const record = parseObject(text.trim());
    if (record === undefined || record[VERSION_FIELD] !== WAKE_PROMPT_FORMAT) {
        return undefined;
    }
    const tab = stringField(record, 'tab');
    const prompt = stringField(record, 'text');
    if (prompt === undefined) {
        return undefined;
    }
    const throughRestart = stringField(record, 'throughRestart');
    return {
        ...(tab === undefined ? {} : { tab }),
        text: prompt,
        ...(throughRestart === undefined ? {} : { throughRestart }),
    };
}
export function formatWakePrompt(prompt) {
    return toJsonlLine({
        [VERSION_FIELD]: WAKE_PROMPT_FORMAT,
        ...(prompt.tab === undefined ? {} : { tab: prompt.tab }),
        text: prompt.text,
        ...(prompt.throughRestart === undefined ? {} : { throughRestart: prompt.throughRestart }),
    });
}
/**
 * The text of each session's last wake or teamrig-passed first prompt, one small file per session (`<id>.prompt.json`), kept until a prompt in the
 * tab it woke matches it, so the turn log tells a prompt teamrig submitted from one the person typed. The match is
 * exact, outer white space aside: a wake text the person edited is theirs. The asks the wake took are kept apart
 * (`<id>.asks.json`): the prompt hook also runs for a prompt that another hook refuses, so a prompt that took the text
 * may never have landed, and only the host's report of a drop (`forget`) takes the asks. Ids are session ids, checked
 * by the roster, so they are safe in a path.
 */
export class WakePrompts {
    files;
    folder;
    constructor(files, folder) {
        this.files = files;
        this.folder = folder;
    }
    async read(id) {
        const text = await this.files.read(this.pathOf(id));
        return text === undefined ? undefined : parseWakePrompt(text);
    }
    /** Keeps the prompt a wake answered and the asks it took, in place of any earlier wake's. */
    async remember(id, prompt, asks = []) {
        if (prompt.tab === undefined || asks.length === 0) {
            await this.files.remove(this.asksPathOf(id));
        }
        else {
            await this.files.write(this.asksPathOf(id), formatTakenAsks({ tab: prompt.tab, asks }));
        }
        await this.files.write(this.pathOf(id), formatWakePrompt(prompt));
    }
    /**
     * The kept wake when `prompt` is the one the tab was told to submit, or the first prompt teamrig passed (any tab);
     * else undefined. A match is removed, so it marks one prompt only; of two hooks taking it at once, only the one that
     * removed it gets it.
     */
    async take(id, prompt) {
        const stored = await this.read(id);
        const tabMatches = stored?.tab === undefined || stored.tab === prompt.tab;
        if (stored === undefined || !tabMatches || stored.text.trim() !== prompt.text.trim()) {
            return undefined;
        }
        return (await this.files.remove(this.pathOf(id))) ? stored : undefined;
    }
    /**
     * Removes the tab's wake that its host dropped, whether or not a prompt took its text (`take`), and hands back the
     * asks it took; a later wake of another tab is kept. None when the drop was reported before: only the call that
     * removed them gets them.
     */
    async forget(id, tab) {
        if ((await this.read(id))?.tab === tab) {
            await this.files.remove(this.pathOf(id));
        }
        const text = await this.files.read(this.asksPathOf(id));
        const taken = text === undefined ? undefined : parseTakenAsks(text);
        return taken?.tab === tab && (await this.files.remove(this.asksPathOf(id))) ? taken.asks : [];
    }
    pathOf(id) {
        return join(this.folder, `${id}.prompt.json`);
    }
    asksPathOf(id) {
        return join(this.folder, `${id}.asks.json`);
    }
}

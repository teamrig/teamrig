import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isStringArray, stringField } from '../core/guards.ts';
import { parseObject, toJsonlLine, VERSION_FIELD } from '../core/jsonl.ts';

/** The format of a wake prompt file; a file in another format reads as no wake prompt. */
export const WAKE_PROMPT_FORMAT = 1;

/**
 * The prompt teamrig had a session submit: a wake check's answer to one tab, or the first prompt teamrig passed to a
 * Claude Code it started.
 */
export interface WakePrompt {
  /**
   * The Claude Code session of the tab told to submit it; absent for a first prompt passed to a new Claude Code, whose
   * session id is not known before it starts, so any tab's prompt can match it.
   */
  readonly tab?: string;
  readonly text: string;
  /**
   * The request time of the pending restart this wake was sent through (#2996): its prompt leaves that request armed,
   * where any other prompt cancels it. Absent for a wake sent with no restart pending.
   */
  readonly throughRestart?: string;
}

/** The format of a file of the asks a wake took; a file in another format reads as none. */
export const TAKEN_ASKS_FORMAT = 1;

/** The asks one tab's last wake took, each as its ask file's text (src/wake/asks.ts `formatWakeAsk`). */
export interface TakenAsks {
  readonly tab: string;
  readonly asks: readonly string[];
}

/** A taken asks file's content; undefined when it is damaged or from another format. */
export function parseTakenAsks(text: string): TakenAsks | undefined {
  const record = parseObject(text.trim());
  if (record === undefined || record[VERSION_FIELD] !== TAKEN_ASKS_FORMAT) {
    return undefined;
  }
  const tab = stringField(record, 'tab');
  const asks = record['asks'];
  return tab === undefined || !isStringArray(asks) ? undefined : { tab, asks };
}

export function formatTakenAsks(taken: TakenAsks): string {
  return toJsonlLine({ [VERSION_FIELD]: TAKEN_ASKS_FORMAT, tab: taken.tab, asks: taken.asks });
}

/** A prompt a tab sent, matched against the stored wake prompt. */
export interface SentWakePrompt {
  readonly tab: string;
  readonly text: string;
}

/** A wake prompt file's content; undefined when it is damaged or from another format. */
export function parseWakePrompt(text: string): WakePrompt | undefined {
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

export function formatWakePrompt(prompt: WakePrompt): string {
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
  private readonly files: Files;
  private readonly folder: string;

  constructor(files: Files, folder: string) {
    this.files = files;
    this.folder = folder;
  }

  async read(id: string): Promise<WakePrompt | undefined> {
    const text = await this.files.read(this.pathOf(id));
    return text === undefined ? undefined : parseWakePrompt(text);
  }

  /** Keeps the prompt a wake answered and the asks it took, in place of any earlier wake's. */
  async remember(id: string, prompt: WakePrompt, asks: readonly string[] = []): Promise<void> {
    if (prompt.tab === undefined || asks.length === 0) {
      await this.files.remove(this.asksPathOf(id));
    } else {
      await this.files.write(this.asksPathOf(id), formatTakenAsks({ tab: prompt.tab, asks }));
    }
    await this.files.write(this.pathOf(id), formatWakePrompt(prompt));
  }

  /**
   * The kept wake when `prompt` is the one the tab was told to submit, or the first prompt teamrig passed (any tab);
   * else undefined. A match is removed, so it marks one prompt only; of two hooks taking it at once, only the one that
   * removed it gets it.
   */
  async take(id: string, prompt: SentWakePrompt): Promise<WakePrompt | undefined> {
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
  async forget(id: string, tab: string): Promise<readonly string[]> {
    if ((await this.read(id))?.tab === tab) {
      await this.files.remove(this.pathOf(id));
    }
    const text = await this.files.read(this.asksPathOf(id));
    const taken = text === undefined ? undefined : parseTakenAsks(text);
    return taken?.tab === tab && (await this.files.remove(this.asksPathOf(id))) ? taken.asks : [];
  }

  private pathOf(id: string): string {
    return join(this.folder, `${id}.prompt.json`);
  }

  private asksPathOf(id: string): string {
    return join(this.folder, `${id}.asks.json`);
  }
}

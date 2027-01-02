import { basename, join } from 'node:path';
import type { Files } from '../core/files.ts';
import { instantField, stringField } from '../core/guards.ts';
import { parseObject, recordVersion, VERSION_FIELD } from '../core/jsonl.ts';
import type { Clock } from '../core/lock.ts';
import type { HiddenRequest, Processes } from './processes.ts';

/**
 * A record of each hidden start while it is under way: one file in `<kit home>/hidden-starts/`, written before the
 * launcher is started and removed once the start has ended, well or not. A caller killed in between, as a hook past
 * its timeout is, can report nothing and leaves its record, which `teamrig check` names (T7981).
 */

/** The record's format; a field added to it raises this. */
export const HIDDEN_START_FORMAT = 1;

/** How long a record left behind is kept, for the lead to hear of it; the next hidden start removes an older one. */
export const HIDDEN_START_KEEP_MS = 7 * 24 * 60 * 60_000;

/** A hidden start under way, or one whose caller was gone before it ended. */
export interface HiddenStart {
  /** The record's file name. */
  readonly name: string;
  /** What was to start (`startedWords`). */
  readonly what: string;
  /** When, in epoch milliseconds. */
  readonly at: number;
}

export interface HiddenStartDeps {
  readonly files: Pick<Files, 'write' | 'remove' | 'list' | 'modifiedAt'>;
  readonly kitHome: string;
  readonly clock: Clock;
  /** teamrig's own entry script, whose command words a record may name. */
  readonly script: string;
  /** A name no other start has. */
  readonly newId: () => string;
}

export function hiddenStartsDir(kitHome: string): string {
  return join(kitHome, 'hidden-starts');
}

/**
 * The words a record names a start by: teamrig's command up to its first flag, or another program's name alone, as
 * its arguments may hold a message's text.
 */
export function startedWords(request: Pick<HiddenRequest, 'command' | 'args'>, script: string): string {
  const [first, ...rest] = request.args;
  if (first !== script) {
    return basename(request.command);
  }
  const flag = rest.findIndex((word) => word.startsWith('-'));
  return ['teamrig', ...(flag < 0 ? rest : rest.slice(0, flag))].join(' ');
}

/** Runs `step`; a record that cannot be kept or cleared never stops the start it is about. */
async function quietly(step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch {
    // The start matters more than its record.
  }
}

/** Removes what is left of starts older than HIDDEN_START_KEEP_MS, a damaged record or a half-written one too. */
async function prune({ files, kitHome, clock }: HiddenStartDeps): Promise<void> {
  const dir = hiddenStartsDir(kitHome);
  for (const name of await files.list(dir)) {
    const path = join(dir, name);
    const changed = await files.modifiedAt(path);
    if (changed !== undefined && clock.now() - changed > HIDDEN_START_KEEP_MS) {
      await files.remove(path);
    }
  }
}

/** `inner`, with a record kept of each hidden start while it is under way. */
export function recordingHiddenStarts(inner: Processes, deps: HiddenStartDeps): Processes {
  return {
    start: (request) => inner.start(request),
    run: (request) => inner.run(request),
    runHidden: (request) => inner.runHidden(request),
    async startHidden(request) {
      const path = join(hiddenStartsDir(deps.kitHome), `${deps.newId()}.json`);
      const record = { [VERSION_FIELD]: HIDDEN_START_FORMAT, at: new Date(deps.clock.now()).toISOString(), what: startedWords(request, deps.script) };
      await quietly(() => deps.files.write(path, `${JSON.stringify(record)}\n`));
      try {
        return await inner.startHidden(request);
      } finally {
        await quietly(() => deps.files.remove(path));
        await quietly(() => prune(deps));
      }
    },
  };
}

/** Every record there now, oldest first; one that is damaged, half written or of another format is left out. */
export async function readHiddenStarts(files: Pick<Files, 'read' | 'list'>, kitHome: string): Promise<HiddenStart[]> {
  const dir = hiddenStartsDir(kitHome);
  const starts: HiddenStart[] = [];
  for (const name of (await files.list(dir)).filter((entry) => entry.endsWith('.json'))) {
    // Gone by now when its start ended after the listing.
    const text = await files.read(join(dir, name));
    const record = text === undefined ? undefined : parseObject(text.trim());
    if (record === undefined || recordVersion(record) !== HIDDEN_START_FORMAT) {
      continue;
    }
    const at = instantField(record, 'at');
    const what = stringField(record, 'what');
    if (at !== undefined && what !== undefined) {
      starts.push({ name, what, at });
    }
  }
  return starts.sort((a, b) => a.at - b.at);
}

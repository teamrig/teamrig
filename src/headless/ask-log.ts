import { createHash } from 'node:crypto';
import { AgedLogFile, STATE_LOG_AGE, type AgedLogDeps, type RecordStays } from '../core/aged-log.ts';
import { isStringArray, stringField, type JsonRecord } from '../core/guards.ts';
import { InOrder } from '../core/in-order.ts';
import { assertWritable, parseJsonl, toJsonlLine } from '../core/jsonl.ts';
import type { AskKind, HostAsk } from '../ports/host/driver.ts';
import { askClosingOf, askKindOf, HEADLESS_FORMAT, redactedClosing, type AskClosing } from './records.ts';

/** An ask nobody answered yet, as it is stored. */
export interface OpenAsk {
  readonly session: string;
  /** The host's id of the ask, its own within the session. */
  readonly ask: string;
  readonly at: string;
  readonly type: AskKind;
  /** What is asked, its secrets hidden. */
  readonly text: string;
  readonly options: readonly string[];
  /** The hash of what was asked to the letter, before any secret was hidden, so what was allowed can be checked later. */
  readonly sha256: string;
}

export interface AskLogDeps extends AgedLogDeps {
  /** Hides each secret in a text before it is stored (core/secrets.ts). */
  readonly redact: (text: string) => string;
}

export interface AskLogPaths {
  /** The team's one ask file (TeamPaths.headlessAsks). */
  readonly live: string;
  /** The state archive, where asks over 14 days old go once they are closed. */
  readonly archive: string;
}

type AskRecord = { readonly kind: 'open'; readonly open: OpenAsk } | { readonly kind: 'closed'; readonly session: string; readonly ask: string; readonly closing: AskClosing };

/** The hash an ask's record keeps of its exact text. */
export function askHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function askRecordOf(record: JsonRecord): AskRecord | undefined {
  const session = stringField(record, 'session');
  const ask = stringField(record, 'ask');
  if (session === undefined || ask === undefined) {
    return undefined;
  }
  if (record['kind'] === 'closed') {
    const closing = askClosingOf(record['closing']);
    return closing === undefined ? undefined : { kind: 'closed', session, ask, closing };
  }
  const at = stringField(record, 'at');
  const type = askKindOf(record['type']);
  const text = stringField(record, 'text');
  const options = record['options'];
  const sha256 = stringField(record, 'sha256');
  return record['kind'] !== 'open' || at === undefined || type === undefined || text === undefined || !isStringArray(options) || sha256 === undefined
    ? undefined
    : { kind: 'open', open: { session, ask, at, type, text, options, sha256 } };
}

/** Each open ask with the record that opened it. An id used again after it closed opens anew. */
function openIn(records: readonly JsonRecord[]): ReadonlyMap<JsonRecord, OpenAsk> {
  const open = new Map<string, { readonly record: JsonRecord; readonly ask: OpenAsk }>();
  for (const record of records) {
    const read = askRecordOf(record);
    if (read?.kind === 'open') {
      open.set(JSON.stringify([read.open.session, read.open.ask]), { record, ask: read.open });
    } else if (read?.kind === 'closed') {
      // The record that opened it may be in the archive already, so a closing alone is no damage.
      open.delete(JSON.stringify([read.session, read.ask]));
    }
  }
  return new Map([...open.values()].map(({ record, ask }) => [record, ask]));
}

/** An open ask stays whatever its age: a person may come back to it after weeks. */
export const staysInAskLog: RecordStays = (records) => {
  const open = openIn(records);
  return (record) => open.has(record);
};

/** Every ask of the team's headless sessions and how it closed (T7985). Its one writer is the team's runner. */
export class AskLog {
  private readonly deps: AskLogDeps;
  private readonly log: AgedLogFile;
  private readonly order = new InOrder();

  constructor(deps: AskLogDeps, paths: AskLogPaths) {
    this.deps = deps;
    this.log = new AgedLogFile(deps, { live: paths.live, archive: paths.archive, name: 'headless-asks' }, STATE_LOG_AGE, undefined, staysInAskLog);
  }

  /** Stores the ask `ask` of `session` as open, its secrets hidden; rejects when it is not stored. */
  open(session: string, ask: HostAsk): Promise<OpenAsk> {
    return this.order.run(async () => {
      await this.openNow();
      const { redact } = this.deps;
      const open: OpenAsk = {
        session,
        ask: ask.id,
        at: this.now(),
        type: ask.kind,
        text: redact(ask.text),
        options: ask.options.map((option) => redact(option)),
        sha256: askHash(ask.text),
      };
      await this.log.append(toJsonlLine({ v: HEADLESS_FORMAT, kind: 'open', ...open }));
      return open;
    });
  }

  /** Closes an open ask; false, with nothing written, when it is not open: the first closing is the one that counts. */
  close(session: string, ask: string, closing: AskClosing): Promise<boolean> {
    return this.order.run(async () => {
      const open = await this.openNow();
      if (!open.some((one) => one.session === session && one.ask === ask)) {
        return false;
      }
      await this.log.append(toJsonlLine({ v: HEADLESS_FORMAT, kind: 'closed', session, ask, at: this.now(), closing: redactedClosing(closing, this.deps.redact) }));
      return true;
    });
  }

  /** The asks open once every write asked for so far is done, oldest first. */
  openAsks(): Promise<readonly OpenAsk[]> {
    return this.order.run(() => this.openNow());
  }

  private async openNow(): Promise<readonly OpenAsk[]> {
    const parse = parseJsonl((await this.log.read()) ?? '');
    assertWritable(this.log.livePath, parse, HEADLESS_FORMAT);
    return [...openIn(parse.records.map(({ record }) => record)).values()];
  }

  private now(): string {
    return new Date(this.deps.clock.now()).toISOString();
  }
}

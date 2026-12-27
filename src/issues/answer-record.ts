import type { Files } from '../core/files.ts';
import { isNonNegativeInteger, isRecord, numberField, stringField, type JsonRecord } from '../core/guards.ts';
import type { Clock, Mutex } from '../core/lock.ts';

/** The version of the record file's shape; a file of another version is refused, never guessed at. */
export const ANSWER_RECORD_VERSION = 1;

/**
 * How old an unfinished answer must be before it may be sent again: long past the longest a post can run, so a second
 * run never posts beside a first one still at it.
 */
export const RESEND_AFTER_MS = 600_000;

const CODE = /^[0-9a-f]{32}$/;

/** One answer to a private advisory: its repository, the advisory's id and the code that binds its text and readers, never the text. */
export interface AnswerKey {
  readonly repo: string;
  readonly id: string;
  readonly code: string;
}

/**
 * An answer being sent, with no known end while it stays so. `resent` says an earlier send of it ended unsure, so a
 * refused resend does not prove that the thread holds nothing.
 */
export interface SendingAnswer extends AnswerKey {
  readonly state: 'sending';
  readonly at: number;
  readonly resent: boolean;
}

/** An answer the thread holds, by the host's id of its comment. */
export interface PostedAnswer extends AnswerKey {
  readonly state: 'posted';
  readonly at: number;
  readonly commentId: number;
}

export type AnswerRecord = SendingAnswer | PostedAnswer;

/**
 * Whether an answer may be posted now: `started`, recorded as sending; `posted` already; `unfinished`, an earlier send
 * whose end is unknown; `too-soon` to send that one again; or `nothing-to-resend`, no unfinished send of it.
 */
export type AnswerStart =
  | { readonly kind: 'started' }
  | { readonly kind: 'posted'; readonly commentId: number }
  | { readonly kind: 'unfinished'; readonly at: number }
  | { readonly kind: 'too-soon'; readonly at: number }
  | { readonly kind: 'nothing-to-resend' };

/** A record file teamrig cannot read: no answer is posted while it stays so, since a lost record is a second comment. */
export class AnswerRecordError extends Error {
  constructor(path: string, why: string) {
    super(`the record of advisory answers ${path} cannot be read (${why}); no answer is posted until it is fixed`);
    this.name = 'AnswerRecordError';
  }
}

function answerOf(value: unknown): AnswerRecord | undefined {
  if (!isRecord(value)) return undefined;
  const repo = stringField(value, 'repo');
  const id = stringField(value, 'id');
  const code = stringField(value, 'code');
  const at = numberField(value, 'at');
  if (!repo || !id || code === undefined || !CODE.test(code) || at === undefined) return undefined;
  const { state, resent, commentId } = value;
  if (state === 'sending' && typeof resent === 'boolean') return { repo, id, code, state, at, resent };
  if (state === 'posted' && isNonNegativeInteger(commentId)) return { repo, id, code, state, at, commentId };
  return undefined;
}

/** The answers in the record file's text; missing text holds none, anything unreadable throws. */
export function parseAnswers(text: string | undefined, path: string): readonly AnswerRecord[] {
  if (text === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AnswerRecordError(path, 'not JSON');
  }
  if (!isRecord(parsed) || parsed['v'] !== ANSWER_RECORD_VERSION) throw new AnswerRecordError(path, 'unknown version');
  const answers = parsed['answers'];
  if (!Array.isArray(answers)) throw new AnswerRecordError(path, 'no answer list');
  return answers.map((value: unknown, index) => {
    const answer = answerOf(value);
    if (answer === undefined) throw new AnswerRecordError(path, `entry ${String(index)} is damaged`);
    return answer;
  });
}

/** The record file's text. */
export function answersText(answers: readonly AnswerRecord[]): string {
  const rows: JsonRecord[] = answers.map((answer) => ({ ...answer }));
  return `${JSON.stringify({ v: ANSWER_RECORD_VERSION, answers: rows })}\n`;
}

export interface AnswerRecordsDeps {
  readonly files: Pick<Files, 'read' | 'write'>;
  /** Held across each read and write, so of two runs of one answer only the first may post it. */
  readonly mutex: Mutex;
  readonly clock: Clock;
  readonly path: string;
}

/**
 * The team's record of the answers it posted in private advisories' threads, kept in one file. A comment cannot be
 * unsent, and a host may show a caller an empty thread, so what was sent is written down before each post.
 */
export class AnswerRecords {
  private readonly deps: AnswerRecordsDeps;

  constructor(deps: AnswerRecordsDeps) {
    this.deps = deps;
  }

  /** The answers recorded for one advisory, oldest first; the repository and the id are matched case aside. */
  async of(repo: string, id: string): Promise<readonly AnswerRecord[]> {
    const { files, mutex, path } = this.deps;
    const answers = await mutex.run(async () => parseAnswers(await files.read(path), path));
    return answers.filter((answer) => sameText(answer.repo, repo) && sameText(answer.id, id));
  }

  /**
   * Records the answer as sending when it may be posted now. A first send needs no record of it; a `resend` needs an
   * unfinished one at least RESEND_AFTER_MS old, and starts its age again, so a second resend at once is too soon.
   */
  async start(key: AnswerKey, resend: boolean): Promise<AnswerStart> {
    return this.change<AnswerStart>((answers) => {
      const known = answers.find((answer) => answer.code === key.code);
      if (known?.state === 'posted') return { result: { kind: 'posted', commentId: known.commentId } };
      if (known === undefined && resend) return { result: { kind: 'nothing-to-resend' } };
      if (known !== undefined && !resend) return { result: { kind: 'unfinished', at: known.at } };
      const now = this.deps.clock.now();
      if (known !== undefined && now - known.at < RESEND_AFTER_MS) return { result: { kind: 'too-soon', at: known.at } };
      return { answers: withAnswer(answers, { ...keyOf(key), state: 'sending', at: now, resent: known !== undefined }), result: { kind: 'started' } };
    });
  }

  /** Records that the thread holds the answer as the comment `commentId`, whether this run posted it or found it there. */
  async posted(key: AnswerKey, commentId: number): Promise<void> {
    await this.change((answers) => ({ answers: withAnswer(answers, { ...keyOf(key), state: 'posted', at: this.deps.clock.now(), commentId }), result: undefined }));
  }

  /**
   * Takes a refused send off the record, so the answer may be posted once the cause is gone. A resent answer stays
   * unfinished: its earlier send may still have reached the thread.
   */
  async refused(key: AnswerKey): Promise<void> {
    await this.change((answers) => {
      const kept = answers.filter((answer) => answer.code !== key.code || answer.state !== 'sending' || answer.resent);
      return kept.length === answers.length ? { result: undefined } : { answers: kept, result: undefined };
    });
  }

  /** One read and, when the step gives a new list, one write of the file, under the mutex. */
  private change<T>(step: (answers: readonly AnswerRecord[]) => { readonly answers?: readonly AnswerRecord[]; readonly result: T }): Promise<T> {
    const { files, mutex, path } = this.deps;
    return mutex.run(async () => {
      const { answers, result } = step(parseAnswers(await files.read(path), path));
      if (answers !== undefined) {
        await files.write(path, answersText(answers));
      }
      return result;
    });
  }
}

/** The key's own fields alone, so nothing else a caller's object holds (a text) reaches the file. */
function keyOf({ repo, id, code }: AnswerKey): AnswerKey {
  return { repo, id, code };
}

function sameText(one: string, other: string): boolean {
  return one.toLowerCase() === other.toLowerCase();
}

/** `answers` with `answer` in place of the one of its code, else added at the end. */
function withAnswer(answers: readonly AnswerRecord[], answer: AnswerRecord): readonly AnswerRecord[] {
  return [...answers.filter((other) => other.code !== answer.code), answer];
}

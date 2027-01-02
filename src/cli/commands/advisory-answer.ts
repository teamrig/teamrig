import { ADVISORY_ANSWER_COMMAND } from '../../composition/connector-commands.ts';
import { advisoriesOf } from '../../composition/advisories.ts';
import { KIT_NAME } from '../../core/home.ts';
import { printable } from '../../core/printable.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { canonicalJson, sha256Hex } from '../../exec/digest.ts';
import type { Advisories, OpenAdvisory } from '../../issues/advisories.ts';
import { AnswerRecords, RESEND_AFTER_MS, type AnswerKey, type AnswerRecord, type AnswerStart } from '../../issues/answer-record.ts';
import { plainEnds, saysAsOurs, shownLine } from '../../outside-text/gateway.ts';
import type { PostText } from '../../outside-text/post-text.ts';
import { noPositionals, requiredFlag, type ParsedArgs } from '../args.ts';
import { bodyFileOf } from '../body-file.ts';
import { fileLockOf } from '../file-locks.ts';
import { openTeamKit, requireConfig } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { approvalRefusal, clearWrite, type GatedTask } from './advisory.ts';
import { listedTracker } from './listed-tracker.ts';
import { checkedPost, checkedRepo } from './team-repo.ts';

/** How many hex digits of the hash a code shows: 128 bits, so no two texts with one code can be searched for. */
const CODE_DIGITS = 32;

const MINUTE_MS = 60_000;

/** The byte order marks some editors put first in a file; they are no part of the text. */
const LEADING_MARKS = /^\ufeff+/u;

/**
 * {@link ADVISORY_ANSWER_COMMAND} `--advisory <id> --body-file <path> [--repo <owner/name>] [--task <T id>] [--code
 * <code>] [--yes [--resend]]` (T8118): posts the file's text as one comment in the private thread of an advisory still
 * open (in triage or a draft) on the team's listed repository that holds it. Without `--yes` it prints the text, who
 * can read the thread and a code that binds both, posting nothing. A comment cannot be unsent, so `--yes` needs
 * `--task`, a task of the caller's that the caller's leader approved with a note naming the advisory id and that code;
 * a root team's lead, who has no leader, passes the preview's `--code` instead. The code is made again from a fresh
 * read, so a changed text or a new reader needs a new approval. The same answer is never posted twice: the team's
 * record and the thread are read first, and one whose end is unknown goes again only with `--resend`, ten minutes on.
 * Exit 1 when no listed repository holds the advisory open or a read, the post or its read-back failed, 2 when refused.
 */
export async function advisoryAnswer(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const id = requiredFlag(args.flags, 'advisory').trim();
  const bodyFile = requiredFlag(args.flags, 'body-file');
  const write = args.switches.has('yes');
  const resend = args.switches.has('resend');
  if (resend && !write) {
    throw new RefusedError('--resend posts an answer whose end is unknown again: give it with --yes, or leave it out');
  }
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const say = (line: string): void => runtime.out.stdout(line);
  const listed = await listedTracker(runtime, kit.paths.team, config, 'read', args.flags.get('repo'));
  if (listed.kind === 'off') {
    say(listed.line);
    return EXIT.ok;
  }
  const { tracker, repos } = listed;
  const checked = await checkedRepo(args, runtime, repos[0] ?? '');
  const text = answerText(await bodyFileOf(bodyFile, runtime, config));
  const post = checkedPost(checked, { subject: '--body-file', kind: 'comment', text }).text;
  const act = `answer ${id}`;
  const gate = write ? await clearWrite(args, checked, { named: id, act }) : undefined;
  const given = args.flags.get('code');
  const { paths } = checked.team;
  const run = {
    advisories: advisoriesOf(runtime.run, runtime.credentials, runtime.env, new SecretScanner(config.register.secretPatterns)),
    records: new AnswerRecords({
      files: runtime.files,
      mutex: fileLockOf(runtime, paths.advisoryAnswersLock, config.lock),
      clock: runtime.clock,
      path: paths.advisoryAnswers,
    }),
    id,
    text,
    post,
    resend,
    now: () => runtime.clock.now(),
    say,
    ...(write ? { codeRefusal: (code: string) => codeRefusal({ code, given, gate, act }) } : {}),
  };
  const told = new Set<string>();
  let failed = false;
  for (const repo of repos) {
    const reach = await tracker.reach(repo, write ? 'write' : 'read');
    if (reach.kind === 'unreachable') {
      say(`FAILED ${repo}: ${reach.reason}`);
      failed = true;
      continue;
    }
    if (!told.has(reach.scope)) {
      told.add(reach.scope);
      say(`ACCESS ${reach.access}`);
    }
    const end = await answerOn({ ...run, repo });
    if (end === 'failed') {
      // The advisory may be this repository's: going on could end in "no open advisory", which was not learned.
      return EXIT.failed;
    }
    if (end === 'absent') {
      continue;
    }
    if (end === 'previewed') {
      say(`PREVIEW nothing was posted; ${KIT_NAME} ${ADVISORY_ANSWER_COMMAND} --advisory ${printable(id)} --repo ${repo} --body-file ${printable(bodyFile)} --yes posts it, once an approval names the advisory and the code`);
    }
    return failed ? EXIT.failed : EXIT.ok;
  }
  if (!failed) {
    say(`FAILED no open advisory ${printable(id)} (in triage or a draft) in ${repos.join(', ')} that this access can see`);
  }
  return EXIT.failed;
}

/**
 * The text as it is shown, coded and posted: LF line ends and no blank end (`plainEnds`), and no byte order mark at its
 * start. The gate drops one such mark of its own, so a text that kept one would be posted as another than was approved.
 */
export function answerText(text: string): string {
  return plainEnds(text.replace(LEADING_MARKS, ''));
}

/**
 * The code that binds one answer: the act, the repository, the advisory, the text and everyone the host lists as able
 * to read the thread. Logins, slugs and the repository ignore case, as the host does, and their order says nothing.
 */
export function answerCode(repo: string, advisory: OpenAdvisory, text: string): string {
  const { users, teams } = advisory.collaborators;
  const content = { text, reporter: advisory.reporter?.toLowerCase() ?? null, users: folded(users), teams: folded(teams) };
  return sha256Hex(canonicalJson(['answer', repo.toLowerCase(), advisory.id, content])).slice(0, CODE_DIGITS);
}

function folded(names: readonly string[]): readonly string[] {
  return names.map((name) => name.toLowerCase()).sort();
}

/** What a code is checked on: the code of the fresh read, the `--code` given, the gated task (undefined for a caller with no leader) and the act. */
export interface CodeCheck {
  readonly code: string;
  readonly given: string | undefined;
  readonly gate: GatedTask | undefined;
  readonly act: string;
}

/**
 * Why the answer of this code may not go, else undefined: a `--code` must be this one, and a caller with a leader needs
 * the approval to name it, whatever `--code` says; a caller with none has only its `--code`.
 */
export function codeRefusal({ code, given, gate, act }: CodeCheck): string | undefined {
  if (given !== undefined && given.trim().toLowerCase() !== code) {
    return `--code is not the code of this answer now (${code}): the text or who can read the thread is not what that preview showed; run the preview again`;
  }
  if (gate !== undefined) {
    return approvalRefusal({ ...gate, named: code, act });
  }
  return given === undefined ? `give --code ${code} once you have read the text and the readers above` : undefined;
}

/** One repository's answer: its port and records, the advisory id, the text, and the printer. */
export interface AnswerRun {
  readonly advisories: Advisories;
  readonly records: AnswerRecords;
  readonly repo: string;
  readonly id: string;
  /** As {@link answerText} gives it: what is shown and coded. */
  readonly text: string;
  /** The same text as the gate passed it: what is posted. */
  readonly post: PostText;
  readonly resend: boolean;
  readonly now: () => number;
  readonly say: (line: string) => void;
  /** Why the answer of a code may not be posted; missing in a preview, which posts nothing. */
  readonly codeRefusal?: (code: string) => string | undefined;
}

/** What one repository came to: the answer posted, shown only, in the thread already, no such open advisory, or a failure. */
export type AnswerOutcome = 'posted' | 'previewed' | 'unchanged' | 'absent' | 'failed';

/**
 * Finds `id` among `repo`'s open advisories (case aside), prints the answer with its readers and code and, unless
 * previewing, posts it once: the code is checked, the thread is read for the same text, the answer is recorded as
 * sending, posted, recorded as posted, and read back. An unsure post stays recorded as sending.
 */
export async function answerOn(run: AnswerRun): Promise<AnswerOutcome> {
  const { advisories, records, repo, text, say } = run;
  const read = await advisories.openAdvisories(repo);
  if (read.kind === 'failed') {
    say(`FAILED ${repo}: ${read.reason}`);
    return 'failed';
  }
  const advisory = read.advisories.find((open) => open.id.toLowerCase() === run.id.toLowerCase());
  if (advisory === undefined) {
    return 'absent';
  }
  const key: AnswerKey = { repo, id: advisory.id, code: answerCode(repo, advisory, text) };
  shownAnswer(run, advisory, key.code).forEach(say);
  const known = await records.of(repo, advisory.id);
  known.filter((answer) => answer.state === 'sending' && answer.code !== key.code).forEach((answer) => say(unfinishedWarning(answer, run.now())));
  if (run.codeRefusal === undefined) {
    return previewed(key, known, say);
  }
  const refused = run.codeRefusal(key.code);
  if (refused !== undefined) {
    throw new RefusedError(`${refused}; nothing was posted`);
  }
  const thread = await advisories.readThread(repo, advisory.id);
  if (thread.kind === 'failed') {
    say(`FAILED ${repo} ${advisory.id}: ${thread.reason}; nothing was posted`);
    return 'failed';
  }
  const same = thread.comments.find((comment) => saysAsOurs(comment.body, text));
  if (same !== undefined) {
    await records.posted(key, same.id);
    say(unchangedLine(key, same.id));
    return 'unchanged';
  }
  const start = await records.start(key, run.resend);
  if (start.kind === 'posted') {
    say(unchangedLine(key, start.commentId));
    return 'unchanged';
  }
  if (start.kind !== 'started') {
    throw new RefusedError(`${startRefusal(start, run.now())}; nothing was posted`);
  }
  return postOnce(run, key);
}

/** Posts the answer recorded as sending, records how that ended, and reads it back. */
async function postOnce(run: AnswerRun, key: AnswerKey): Promise<AnswerOutcome> {
  const { advisories, records, text, post, say } = run;
  const shown = `${key.repo} ${key.id}`;
  const end = await advisories.postAnswer(key.repo, key.id, post);
  if (end.kind === 'refused') {
    await records.refused(key);
    say(`FAILED ${shown}: ${end.reason}; nothing was posted`);
    return 'failed';
  }
  if (end.kind === 'unsure') {
    say(`FAILED ${shown}: ${end.reason}; the answer may be in the thread: look at it on the advisory's page, and post it again with --resend only if it is not there`);
    return 'failed';
  }
  await records.posted(key, end.commentId);
  const back = await advisories.readAnswer(key.repo, key.id, end.commentId);
  const comment = `comment ${String(end.commentId)}`;
  if (back.kind === 'failed') {
    say(`FAILED ${shown}: posted as ${comment}, but it could not be read back: ${back.reason}; look at it on the advisory's page`);
    return 'failed';
  }
  if (!saysAsOurs(back.comment.body, text)) {
    say(`FAILED ${shown}: posted as ${comment}, but the thread holds another text than the one approved; look at it on the advisory's page`);
    return 'failed';
  }
  say(`POSTED ${shown}: ${comment}, read back as approved`);
  return 'posted';
}

/** The lines that show what is approved: the advisory (its summary escaped, a reporter's text), its readers, the whole text and the code. */
function shownAnswer(run: AnswerRun, advisory: OpenAdvisory, code: string): readonly string[] {
  const { users, teams } = advisory.collaborators;
  const listed = (names: readonly string[]): string => (names.length === 0 ? 'none' : names.map(printable).join(', '));
  return [
    `ANSWER ${run.repo} ${advisory.id} (${advisory.state}): ${shownLine(advisory.summary)}`,
    `READERS besides the repository's maintainers: reporter ${advisory.reporter === undefined ? 'not named' : printable(advisory.reporter)}; users ${listed(users)}; teams ${listed(teams)}`,
    `TEXT ${String(run.text.length)} characters:`,
    ...run.text.split('\n').map((line) => `  | ${printable(line)}`),
    `CODE ${code}`,
  ];
}

/** A preview's end: the answer in the thread already by the team's record, or shown only. */
function previewed(key: AnswerKey, known: readonly AnswerRecord[], say: (line: string) => void): AnswerOutcome {
  const posted = known.find((answer) => answer.code === key.code);
  if (posted?.state === 'posted') {
    say(unchangedLine(key, posted.commentId));
    return 'unchanged';
  }
  if (posted !== undefined) {
    say('WARN an earlier run began to post this answer and its end is unknown: look at the thread on the advisory\'s page before --resend');
  }
  return 'previewed';
}

function unchangedLine(key: AnswerKey, commentId: number): string {
  return `UNCHANGED ${key.repo} ${key.id}: the thread already holds this answer as comment ${String(commentId)}`;
}

function minutesSince(at: number, now: number): string {
  return `${String(Math.max(0, Math.floor((now - at) / MINUTE_MS)))} min ago`;
}

function unfinishedWarning(answer: AnswerRecord, now: number): string {
  return `WARN another answer to this advisory (code ${answer.code}) was begun ${minutesSince(answer.at, now)} and its end is unknown: look at the thread on the advisory's page, as it may already hold an answer`;
}

/** Why an answer that did not start may not be posted now, in a refusal's words. */
function startRefusal(start: Exclude<AnswerStart, { readonly kind: 'started' | 'posted' }>, now: number): string {
  switch (start.kind) {
    case 'unfinished':
      return `an earlier run began to post this answer ${minutesSince(start.at, now)} and its end is unknown: look at the thread on the advisory's page, and give --resend only if the answer is not there`;
    case 'too-soon':
      return `this answer was begun ${minutesSince(start.at, now)}: --resend goes from ${String(RESEND_AFTER_MS / MINUTE_MS)} minutes after, once an earlier run cannot still be posting it`;
    case 'nothing-to-resend':
      return 'no unfinished post of this answer is on record: leave --resend out';
  }
}

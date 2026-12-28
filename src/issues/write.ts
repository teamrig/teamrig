import { KIT_NAME } from '../core/home.ts';
import { privateShapeIn } from '../core/private-shapes.ts';
import type { SecretScanner } from '../core/secrets.ts';
import { lengthOf, sameText } from '../outside-text/outside-text.ts';
import { targetText, type Assignees, type CloseReason, type CommentEditable, type Comments, type HostAccess, type IssueStore, type IssueTarget, type LabelFiles, type Labels, type Reopenable, type Transferable } from './host.ts';
import type { HostLabelFile, LabelNaming, LabelSpec } from './host.ts';
import { LABEL_FILE } from './label-file.ts';
import { areaLabelSpec, MANAGED_LABEL_SPECS, specHeldAs } from './managed-labels.ts';
import { taskIdIn } from './posted.ts';

/** The longest comment GitHub takes; another host's limit is checked by the host itself. */
export const MAX_COMMENT = 65_536;

/** The longest label name GitHub takes. */
export const MAX_LABEL = 50;

/**
 * What to write on one issue or pull request: a comment, a close (with its reason when given), or a comment and then a
 * close. A duplicate close may name the issue it duplicates, which the host links.
 */
export interface IssueWrite {
  readonly target: IssueTarget;
  readonly comment?: string;
  readonly close: boolean;
  readonly reason?: CloseReason;
  readonly duplicateOf?: IssueTarget;
}

/** The new body (the description) of one issue or pull request. */
export interface BodyWrite {
  readonly target: IssueTarget;
  readonly body: string;
}

/**
 * Replaces the body of one issue or pull request through `host`, one line said for each step: ACCESS, then EDITED,
 * or FAILED with the host's reason. The host is reached before the write, so a key that cannot be read changes
 * nothing. True when the body was replaced.
 */
export async function editIssueBody(host: HostAccess & IssueStore, write: BodyWrite, say: (line: string) => void): Promise<boolean> {
  const shown = targetText(write.target);
  const reach = await host.reach(write.target.repo, 'write');
  if (reach.kind === 'unreachable') {
    say(`FAILED ${shown}: ${reach.reason}; nothing was changed`);
    return false;
  }
  say(`ACCESS ${reach.access}`);
  const edited = await host.editBody(write.target, write.body);
  if (edited.kind === 'failed') {
    say(`FAILED ${shown}: ${edited.reason}; the body is as it was`);
    return false;
  }
  say(`EDITED ${shown}: its body is now ${write.body.length} characters`);
  return true;
}

/**
 * The new text of one comment posted on an issue or pull request (T5081): `comment` as the caller named it (the
 * tracker's id or a link to it), `confirmed` once the caller saw the dry run and asked for the edit.
 */
export interface CommentWrite {
  readonly target: IssueTarget;
  readonly comment: string;
  readonly body: string;
  readonly confirmed: boolean;
}

/** How a comment edit ended: the text replaced, only shown (a dry run, or no change), refused before any write, or failed. */
export type CommentEditEnd = { readonly kind: 'edited' | 'shown' | 'failed' } | { readonly kind: 'refused'; readonly reason: string };

/**
 * Replaces the text of one posted comment through `host`, one line said for each step: ACCESS, then DRY RUN (without
 * `confirmed`), SAME (the text is already the new one) or EDITED, or FAILED with the host's reason. A tracker without
 * the comment edit capability, or a comment the tracker's links do not name, is failed before anything is reached. The
 * comment is read first, and only one the access's own login wrote is changed: another's is refused, as an edit there
 * would put the team's words under someone else's name; one the thread does not hold is failed.
 */
export async function editPostedComment(host: HostAccess & Assignees & CommentEditable, write: CommentWrite, say: (line: string) => void): Promise<CommentEditEnd> {
  const shown = targetText(write.target);
  const failed = (reason: string): CommentEditEnd => {
    say(`FAILED ${shown}: ${reason}; nothing was changed`);
    return { kind: 'failed' };
  };
  const edits = host.commentEdits;
  if (edits === undefined) {
    return failed('its tracker cannot edit a posted comment');
  }
  const id = edits.commentId(write.comment);
  if (id === undefined) {
    return { kind: 'refused', reason: `--comment ${write.comment} names no comment: give its id or the link to it, as the tracker shows it` };
  }
  const reach = await host.reach(write.target.repo, 'write');
  if (reach.kind === 'unreachable') {
    return failed(reach.reason);
  }
  say(`ACCESS ${reach.access}`);
  const viewer = await host.viewer(write.target.repo);
  if (viewer.kind === 'failed') {
    return failed(viewer.reason);
  }
  const posted = await edits.commentOf(write.target, id);
  if (posted.kind === 'failed') {
    return failed(posted.reason);
  }
  if (posted.kind === 'missing') {
    return failed(`it holds no comment ${id} the access can see`);
  }
  // Some trackers fold logins by case; a tracker whose ids are case-exact never gives two that fold together.
  if (posted.author.toLowerCase() !== viewer.login.toLowerCase()) {
    return { kind: 'refused', reason: `comment ${id} of ${shown} was written by ${posted.author}, not ${viewer.login} whose access writes: only a comment that access posted is edited` };
  }
  if (sameText(posted.body, write.body)) {
    say(`SAME ${shown}: comment ${id} already says that`);
    return { kind: 'shown' };
  }
  if (!write.confirmed) {
    say(`DRY RUN ${shown}: comment ${id}, now ${lengthOf(posted.body)} characters, would become ${write.body.length}; rerun with --yes to edit it`);
    return { kind: 'shown' };
  }
  const edited = await edits.editComment(write.target, id, write.body);
  if (edited.kind === 'failed') {
    say(`FAILED ${shown}: ${edited.reason}; comment ${id} is as it was`);
    return { kind: 'failed' };
  }
  say(`EDITED ${shown}: comment ${id} is now ${write.body.length} characters`);
  return { kind: 'edited' };
}

/** The labels to add to one issue or pull request and those to take off it. */
export interface LabelWrite {
  readonly target: IssueTarget;
  readonly add: readonly string[];
  readonly remove: readonly string[];
  /** The labels the team's github.areaOwners names (lowercase): one the repository lacks is made in the area look (T4053). */
  readonly areaLabels?: readonly string[];
}

/** Why `label` is no label name a host takes, or undefined when it is one: holding a control character, empty, padded or too long. */
export function labelRefusal(label: string): string | undefined {
  if (/\p{Cc}/u.test(label)) {
    return `the label ${JSON.stringify(label)} holds a control character`;
  }
  if (label.trim() === '') {
    return 'a label name is empty';
  }
  if (label.trim() !== label) {
    return `the label ${JSON.stringify(label)} starts or ends with a space`;
  }
  return label.length > MAX_LABEL ? `the label ${JSON.stringify(label)} is ${label.length} characters, over the ${MAX_LABEL} a label may hold` : undefined;
}

/** The labels as a line shows them: each quoted, as a label is outside text and may hold a comma or a space. */
function labelsText(labels: readonly string[]): string {
  return labels.map((label) => JSON.stringify(label)).join(', ');
}

/** A label the repository lacks that teamrig may make: its spec, and why it may, as the MADE line says it. */
interface LabelToMake {
  readonly label: LabelSpec;
  readonly source: string;
}

/** Where the specs of a label a repository lacks come from: its label file, read at most once a run, and the team's area labels. */
interface LabelSources {
  readonly labelFile: () => Promise<HostLabelFile>;
  readonly areaLabels: readonly string[];
}

/**
 * How `label`, which `repo` lacks, is made: as teamrig's own (MANAGED_LABEL_SPECS, its case exact), else as the
 * repository's label file names it (its case aside, as GitHub's label names ignore case), else in the area look when
 * it is one of `from.areaLabels` (lowercase, as the config keeps them). Else the reason it is not made, so a typo
 * never makes a new label. `label` is named as the tracker holds it (`labelName`), so each spec is found, and made,
 * under the name it has there.
 */
async function missingLabel(repo: string, label: string, from: LabelSources, labelName: LabelNaming): Promise<LabelToMake | string> {
  const managed = specHeldAs(MANAGED_LABEL_SPECS, label, labelName);
  if (managed !== undefined) {
    return { label: managed, source: 'one teamrig makes' };
  }
  const file = await from.labelFile();
  if (file.kind === 'failed') {
    return file.reason;
  }
  const named = file.kind === 'read' ? file.labels.find((spec) => labelName(spec.name).toLowerCase() === label.toLowerCase()) : undefined;
  if (named !== undefined) {
    return { label: { ...named, name: labelName(named.name) }, source: `as its ${LABEL_FILE} names it` };
  }
  const area = from.areaLabels.find((name) => labelName(name) === label.toLowerCase());
  if (area !== undefined) {
    return { label: areaLabelSpec(labelName(area)), source: "as the team config's github.areaOwners names it" };
  }
  const where = file.kind === 'read' ? `its ${LABEL_FILE} does not name it` : `it has no ${LABEL_FILE}`;
  return `${repo} has no label ${JSON.stringify(label)}, and ${where}: add it to that file or make it there first, as adding it here would make a new one`;
}

/**
 * Adds and takes off labels through `host`, one line said for each step: ACCESS, then MADE, LABELED and UNLABELED, or
 * FAILED with the reason. Every label to add must already be one of the repository's, read before any write, or one
 * teamrig makes, or one its label file or the team's github.areaOwners names (made first), so a typo never makes a
 * new label; the first failure stops it, and a failure after a write says what was done. True when every step was done.
 * The label file is a file of the repository, so it is read through `files`, the code host, which may be another host
 * than the tracker.
 */
export async function labelIssue(host: HostAccess & Labels, files: LabelFiles, write: LabelWrite, say: (line: string) => void): Promise<boolean> {
  const shown = targetText(write.target);
  const reach = await host.reach(write.target.repo, 'write');
  if (reach.kind === 'unreachable') {
    say(`FAILED ${shown}: ${reach.reason}; nothing was changed`);
    return false;
  }
  say(`ACCESS ${reach.access}`);
  const toMake: LabelToMake[] = [];
  let fileRead: Promise<HostLabelFile> | undefined;
  const from: LabelSources = { labelFile: () => (fileRead ??= files.labelFile(write.target.repo)), areaLabels: write.areaLabels ?? [] };
  // Each label goes by the name the tracker holds it under, which every line below says: what the issue will show.
  const labelName: LabelNaming = (label) => host.labelName(label);
  const add = write.add.map(labelName);
  const remove = write.remove.map(labelName);
  for (const label of add) {
    const found = await host.labelExists(write.target.repo, label);
    if (found.kind === 'found') {
      continue;
    }
    const make = found.kind === 'failed' ? found.reason : await missingLabel(write.target.repo, label, from, labelName);
    if (typeof make === 'string') {
      say(`FAILED ${shown}: ${make}; nothing was changed`);
      return false;
    }
    toMake.push(make);
  }
  // A label made stays in the repository, so a later failure names it rather than saying nothing changed.
  const done: string[] = [];
  const failed = (reason: string): false => {
    say(`FAILED ${shown}: ${reason}${done.length === 0 ? '; nothing was changed' : `; it already ${done.join(', ')}`}`);
    return false;
  };
  for (const { label, source } of toMake) {
    const made = await host.createLabel(write.target.repo, label);
    if (made.kind === 'failed') {
      return failed(made.reason);
    }
    say(`MADE ${write.target.repo}: the label ${JSON.stringify(label.name)}, ${source}`);
    done.push(`made the label ${JSON.stringify(label.name)}`);
  }
  if (add.length > 0) {
    const added = await host.addLabels(write.target, add);
    if (added.kind === 'failed') {
      return failed(added.reason);
    }
    say(`LABELED ${shown}: ${labelsText(add)}`);
    done.push(`added ${labelsText(add)}`);
  }
  for (const label of remove) {
    const removed = await host.removeLabel(write.target, label);
    if (removed.kind === 'failed') {
      say(`FAILED ${shown}: ${removed.reason}${done.length === 0 ? '' : `; it already ${done.join(', ')}`}`);
      return false;
    }
    say(`UNLABELED ${shown}: ${JSON.stringify(label)}`);
    done.push(`took off ${JSON.stringify(label)}`);
  }
  return true;
}

/**
 * Why `text` may not be posted as `subject`, or undefined when it may: it is empty, too long, carries a secret
 * shape or private data (a home folder path, an e-mail address: core/private-shapes.ts), or names a task id (a team's
 * own number, which means nothing on the host: posted.ts). A refusal names the shape, never the text.
 */
export function postRefusal(subject: string, text: string, scanner: SecretScanner): string | undefined {
  if (text.trim() === '') {
    return `${subject} is empty`;
  }
  if (text.length > MAX_COMMENT) {
    return `${subject} is ${text.length} characters, over the ${MAX_COMMENT} a comment may hold`;
  }
  const secret = scanner.refusal(subject, text);
  if (secret !== undefined) {
    return secret;
  }
  const shape = privateShapeIn(text);
  if (shape !== undefined) {
    return `${subject} holds private data (${shape.description}): take it out, as a post may be read by anyone`;
  }
  const named = taskIdIn(text);
  return named === undefined ? undefined : `${subject} names the task id ${named}: a task id is the team's own, so nothing posted shows one (name issues by #number)`;
}

/**
 * Writes `write` through `host`, one line said for each step: ACCESS (how the host is reached), then COMMENTED
 * and CLOSED, or FAILED with the host's reason. The host is reached before any write, so a key that cannot be
 * read writes nothing; so does an issue the duplicate close names that the host has not, read before the comment.
 * A failed comment closes nothing, and a close that fails after its comment says so, so a rerun does not post the
 * comment twice. True when every step was done.
 */
export async function writeIssue(host: HostAccess & IssueStore & Comments, write: IssueWrite, say: (line: string) => void): Promise<boolean> {
  const shown = targetText(write.target);
  const reach = await host.reach(write.target.repo, 'write');
  if (reach.kind === 'unreachable') {
    say(`FAILED ${shown}: ${reach.reason}; nothing was written`);
    return false;
  }
  say(`ACCESS ${reach.access}`);
  const duplicate = write.close && write.duplicateOf !== undefined ? await duplicateIdOf(host, write.duplicateOf) : undefined;
  if (duplicate?.kind === 'refused') {
    say(`FAILED ${shown}: ${duplicate.reason}; nothing was written`);
    return false;
  }
  if (write.comment !== undefined) {
    const commented = await host.comment(write.target, write.comment);
    if (commented.kind === 'failed') {
      say(`FAILED ${shown}: ${commented.reason}${write.close ? '; it was not closed' : ''}`);
      return false;
    }
    say(`COMMENTED ${shown}`);
  }
  if (!write.close) {
    return true;
  }
  const closed = await host.close(write.target, write.reason, duplicate?.id);
  if (closed.kind === 'failed') {
    const rerun = write.comment === undefined ? '' : `; the comment was posted: rerun ${KIT_NAME} issue close ${shown} without --comment`;
    say(`FAILED ${shown}: ${closed.reason}${rerun}`);
    return false;
  }
  const of = write.duplicateOf === undefined ? '' : ` of ${targetText(write.duplicateOf)}`;
  say(`CLOSED ${shown}${write.reason === undefined ? '' : ` as ${write.reason}${of}`}`);
  return true;
}

/** One closed issue or pull request to open again, with a comment posted first when one is given. */
export interface ReopenWrite {
  readonly target: IssueTarget;
  readonly comment?: string;
}

/**
 * Reopens `write.target` through `host`, one line said for each step: ACCESS, then COMMENTED and REOPENED, or FAILED
 * with the host's reason. A tracker without the reopen capability (plugin API 0.7.0) is refused before anything is
 * reached; the host is reached before any write, so a key that cannot be read writes nothing. A failed comment reopens
 * nothing, and a reopen that fails after its comment says so, so a rerun does not post the comment twice. True when
 * every step was done.
 */
export async function reopenIssue(host: HostAccess & Comments & Reopenable, write: ReopenWrite, say: (line: string) => void): Promise<boolean> {
  const shown = targetText(write.target);
  const reopen = host.reopen;
  if (reopen === undefined) {
    say(`FAILED ${shown}: its tracker cannot reopen an issue (plugin API 0.7.0 adds it); nothing was written`);
    return false;
  }
  const reach = await host.reach(write.target.repo, 'write');
  if (reach.kind === 'unreachable') {
    say(`FAILED ${shown}: ${reach.reason}; nothing was written`);
    return false;
  }
  say(`ACCESS ${reach.access}`);
  if (write.comment !== undefined) {
    const commented = await host.comment(write.target, write.comment);
    if (commented.kind === 'failed') {
      say(`FAILED ${shown}: ${commented.reason}; it was not reopened`);
      return false;
    }
    say(`COMMENTED ${shown}`);
  }
  const reopened = await reopen.reopenIssue(write.target);
  if (reopened.kind === 'failed') {
    const rerun = write.comment === undefined ? '' : `; the comment was posted: rerun ${KIT_NAME} issue reopen ${shown} without --comment`;
    say(`FAILED ${shown}: ${reopened.reason}${rerun}`);
    return false;
  }
  say(`REOPENED ${shown}`);
  return true;
}

/** One issue to move to another repository of the team: moved only with `confirmed`, else the move is only said. */
export interface TransferWrite {
  readonly target: IssueTarget;
  readonly toRepo: string;
  readonly confirmed: boolean;
}

/**
 * Moves `write.target` to `write.toRepo` through `host`, one line said for each step: ACCESS for each repository,
 * then MOVED with the place it holds now, WOULD MOVE when not confirmed, or FAILED with the reason. A tracker without
 * the move capability is refused before anything is reached, as is a move to the repository it is in; both
 * repositories are reached for a write first, so an access that cannot write to either moves nothing. Ends `moved`
 * with the place it holds now, `said` when only said as not confirmed, else `failed`.
 */
export async function transferIssue(host: HostAccess & Transferable, write: TransferWrite, say: (line: string) => void): Promise<TransferEnd> {
  const shown = targetText(write.target);
  const transfers = host.transfers;
  if (transfers === undefined) {
    say(`FAILED ${shown}: its tracker cannot move an issue to another repository; nothing was written`);
    return FAILED_TRANSFER;
  }
  if (write.toRepo.toLowerCase() === write.target.repo.toLowerCase()) {
    say(`FAILED ${shown}: it is in ${write.toRepo} already; nothing was written`);
    return FAILED_TRANSFER;
  }
  for (const repo of new Set([write.target.repo, write.toRepo])) {
    const reach = await host.reach(repo, 'write');
    if (reach.kind === 'unreachable') {
      say(`FAILED ${shown}: ${reach.reason}; nothing was written`);
      return FAILED_TRANSFER;
    }
    say(`ACCESS ${reach.access}`);
  }
  if (!write.confirmed) {
    say(`WOULD MOVE ${shown} -> ${write.toRepo}: rerun with --yes to move it`);
    return { kind: 'said' };
  }
  const moved = await transfers.transferIssue(write.target, write.toRepo);
  if (moved.kind !== 'moved') {
    say(`FAILED ${shown}: ${moved.reason}${moved.kind === 'refused' ? '; nothing was written' : ''}`);
    return FAILED_TRANSFER;
  }
  say(`MOVED ${shown} -> ${targetText(moved.target)}`);
  return { kind: 'moved', target: moved.target };
}

/** How a move ended: moved to the place it holds now, only said (not confirmed), or failed with its reason said. */
export type TransferEnd = { readonly kind: 'moved'; readonly target: IssueTarget } | { readonly kind: 'said' } | { readonly kind: 'failed' };

const FAILED_TRANSFER: TransferEnd = { kind: 'failed' };

/** The host's id of the issue a duplicate close names, or why it cannot be named: the host has no such issue, or the read failed. */
async function duplicateIdOf(host: IssueStore, original: IssueTarget): Promise<{ readonly kind: 'found'; readonly id: number } | { readonly kind: 'refused'; readonly reason: string }> {
  const read = await host.issueId(original);
  if (read.kind === 'found') {
    return read;
  }
  const reason = read.kind === 'failed' ? read.reason : `${targetText(original)} is no issue the access can see: name an existing one as the original`;
  return { kind: 'refused', reason };
}

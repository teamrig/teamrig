import { withoutRunIds } from '../core/run-id.ts';

/**
 * The commits a register note names (T3044): runs of 7 to 40 hex digits, the runs `ship.ts merge` reads an approval's
 * note for (tools/ship/approval.ts), in either case here (T3094): a head written in upper case names a commit as well.
 */
const COMMIT_RUN = /\b[0-9a-f]{7,40}\b/gi;

/** The commit ids `text` names, in order and in lower case; none for no text. A run id names none (T8108). */
export function commitsNamed(text: string | null): readonly string[] {
  return (withoutRunIds(text ?? '').match(COMMIT_RUN) ?? []).map((sha) => sha.toLowerCase());
}

/**
 * The commits `note` names that `approvedNote` does not, either one abbreviated: heads the approval never saw.
 * Any other commit (say main's) counts too, which only asks for the approval again.
 */
export function unapprovedCommits(note: string | null, approvedNote: string | null): readonly string[] {
  const approved = commitsNamed(approvedNote);
  return commitsNamed(note).filter((sha) => !approved.some((named) => named.startsWith(sha) || sha.startsWith(named)));
}

/** Whether `note` names a commit that `approvedNote` does not (`unapprovedCommits`). */
export function namesUnapprovedCommit(note: string | null, approvedNote: string | null): boolean {
  return unapprovedCommits(note, approvedNote).length > 0;
}

/**
 * Whether `note` names the head `approvedNote` approved, and no other commit (T3094): at least one commit,
 * each one the approval names, and one written out at least as fully as the approval writes it. A note naming no
 * commit, or the head only by a shorter prefix, a ref, a pull request or "the new head", is no proof the head is
 * unchanged.
 */
export function namesApprovedHead(note: string | null, approvedNote: string | null): boolean {
  const approved = commitsNamed(approvedNote);
  const named = commitsNamed(note);
  return named.length > 0 && !namesUnapprovedCommit(note, approvedNote) && named.some((sha) => approved.some((head) => sha.startsWith(head)));
}

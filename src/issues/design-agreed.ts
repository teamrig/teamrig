import { DESIGN_LABEL } from './design-label.ts';
import { targetText, type IssueStore, type IssueTarget, type Labels } from './host.ts';

/**
 * The sections a design issue's body must hold before it is agreed (T7254): how the change is tested and proven live,
 * and which teams, sessions and contracts it touches, so each side signs before the work starts and the approver
 * checks the change against what was agreed. The design issue form asks for both under these headings.
 */
export const DESIGN_SECTIONS = ['Tests and proof', 'Interfaces'] as const;

/** What an issue form writes under a heading left empty: no answer, so the section counts as missing. */
const NO_RESPONSE = '_No response_';

/** A Markdown ATX heading: up to three spaces, one to six #, then its text, any closing #s dropped. */
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/u;

/** A code fence's opening or closing line, inside which a # line is code and no heading. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/u;

/** A heading's text as it is compared: trimmed, inner runs of space made one, case aside. */
function headingKey(text: string): string {
  return text.trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** Each heading of `body` with the text under it up to the next heading, fenced code skipped as heading-free. */
function sectionsOf(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  let current: string | undefined;
  let lines: string[] = [];
  let fence: string | undefined;
  const close = (): void => {
    if (current !== undefined) {
      // A heading named twice counts once it holds text under either.
      const before = sections.get(current) ?? '';
      sections.set(current, `${before}\n${lines.join('\n')}`.trim());
    }
  };
  for (const line of body.split(/\r?\n/u)) {
    const fenceMark = FENCE.exec(line)?.[1];
    if (fenceMark !== undefined) {
      if (fence === undefined) {
        fence = fenceMark[0];
      } else if (fenceMark[0] === fence) {
        fence = undefined;
      }
      lines.push(line);
      continue;
    }
    const heading = fence === undefined ? HEADING.exec(line) : null;
    if (heading === null) {
      lines.push(line);
      continue;
    }
    close();
    current = headingKey(heading[1] ?? '');
    lines = [];
  }
  close();
  return sections;
}

/**
 * The required design sections (DESIGN_SECTIONS) that `body` lacks, in that order: a section counts only under a
 * Markdown heading of its name, case aside, with text before the next heading that is not an issue form's
 * `_No response_`.
 */
export function designSectionsMissing(body: string): string[] {
  const sections = sectionsOf(body);
  return DESIGN_SECTIONS.filter((name) => {
    const text = sections.get(headingKey(name));
    return text === undefined || text === '' || text === NO_RESPONSE;
  });
}

/** Whether taking `remove` off may mark a design agreed: go, refused with its line, or the read failed with its reason. */
export type DesignAgreedCheck = { readonly kind: 'go' } | { readonly kind: 'refused'; readonly line: string } | { readonly kind: 'failed'; readonly reason: string };

/**
 * Checks a label removal that would mark a design issue agreed (T7254): when `remove` names the design label and
 * `target` carries it, the issue's body must hold every DESIGN_SECTIONS section, else the removal is refused naming
 * the missing ones. Any other removal, or one on an item without the label, goes without a read.
 */
export async function designAgreedCheck(tracker: Pick<IssueStore, 'thread'> & Pick<Labels, 'labelName'>, target: IssueTarget, remove: readonly string[]): Promise<DesignAgreedCheck> {
  const design = headingKey(tracker.labelName(DESIGN_LABEL));
  if (!remove.some((label) => headingKey(tracker.labelName(label)) === design)) {
    return { kind: 'go' };
  }
  const read = await tracker.thread(target);
  if (read.kind === 'failed') {
    return { kind: 'failed', reason: read.reason };
  }
  if (read.kind === 'missing') {
    return { kind: 'failed', reason: 'no such issue or pull request' };
  }
  if (!read.thread.labels.some((label) => headingKey(label) === design)) {
    return { kind: 'go' };
  }
  const missing = designSectionsMissing(read.thread.body);
  if (missing.length === 0) {
    return { kind: 'go' };
  }
  const names = missing.map((name) => JSON.stringify(name)).join(' and ');
  return {
    kind: 'refused',
    line: `REFUSED ${targetText(target)}: a design is agreed only once its body holds the ${DESIGN_SECTIONS.map((name) => JSON.stringify(name)).join(' and ')} sections, each under its heading with an answer, and it lacks ${names}: edit the body (issue edit) to add them, then take the ${JSON.stringify(DESIGN_LABEL)} label off; nothing was changed`,
  };
}

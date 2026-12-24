import { designSectionsMissingIn } from '../outside-text/gateway.ts';
import { DESIGN_LABEL } from './design-label.ts';
import { DESIGN_SECTIONS, headingKey } from './design-sections.ts';
import { targetText, type IssueStore, type IssueTarget, type Labels } from './host.ts';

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
  const missing = designSectionsMissingIn(read.thread.body);
  if (missing.length === 0) {
    return { kind: 'go' };
  }
  const names = missing.map((name) => JSON.stringify(name)).join(' and ');
  return {
    kind: 'refused',
    line: `REFUSED ${targetText(target)}: a design is agreed only once its body holds the ${DESIGN_SECTIONS.map((name) => JSON.stringify(name)).join(' and ')} sections, each under its heading with an answer, and it lacks ${names}: edit the body (issue edit) to add them, then take the ${JSON.stringify(DESIGN_LABEL)} label off; nothing was changed`,
  };
}

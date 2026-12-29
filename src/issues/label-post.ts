import type { PostGate } from '../outside-text/post-gate.ts';
import { drawnLine } from '../outside-text/unseen.ts';
import type { LabelSpec } from './host.ts';

/**
 * Why the label `spec` may not be made, or undefined when it may: `gate` reads its name, then its description, as both
 * are shown to everyone who opens the repository. A label the repository already has posts nothing new, so only a
 * maker asks.
 */
export function labelPostRefusal(spec: LabelSpec, gate: PostGate): string | undefined {
  // The name may be what is refused, so the reason shows it with every unseen character written out.
  const named = `the label ${drawnLine(JSON.stringify(spec.name))}`;
  const name = gate({ subject: named, kind: 'label', text: spec.name });
  if (name.kind === 'refused') {
    return name.reason;
  }
  const description = gate({ subject: `the description of ${named}`, kind: 'label-description', text: spec.description });
  return description.kind === 'refused' ? description.reason : undefined;
}

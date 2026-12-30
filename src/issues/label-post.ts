import type { PostGate } from '../outside-text/post-gate.ts';
import { drawnLine } from '../outside-text/unseen.ts';
import type { LabelPost, LabelSpec } from './host.ts';

/** A label a host may be handed to make, or why it may not be made. */
export type GatedLabel = { readonly kind: 'post'; readonly label: LabelPost } | { readonly kind: 'refused'; readonly reason: string };

/**
 * The label `spec` as a host takes it: `gate` reads its name, then its description, as both are shown to everyone who
 * opens the repository. A label the repository already has posts nothing new, so only a maker asks.
 */
export function labelPost(spec: LabelSpec, gate: PostGate): GatedLabel {
  // The name may be what is refused, so the reason shows it with every unseen character written out.
  const named = `the label ${drawnLine(JSON.stringify(spec.name))}`;
  const name = gate({ subject: named, kind: 'label', text: spec.name });
  if (name.kind === 'refused') {
    return name;
  }
  const description = gate({ subject: `the description of ${named}`, kind: 'label-description', text: spec.description });
  return description.kind === 'refused' ? description : { kind: 'post', label: { name: name.text, color: spec.color, description: description.text } };
}

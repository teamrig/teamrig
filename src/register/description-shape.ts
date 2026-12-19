/**
 * The shape a task's description is written in so a person reads and edits it (T7379): plain sections, each opened
 * by its label, `What:` (one plain sentence), `Why:`, `Done when:` (the proof) and `Details:`. The shape is advice:
 * add and update name what a description lacks, and show prints the sections it holds, but no record is refused, so
 * every description written before the shape still reads.
 */

/** The sections in the order show prints them. */
export const DESCRIPTION_SECTIONS = ['What', 'Why', 'Done when', 'Details'] as const;

export type DescriptionSection = (typeof DESCRIPTION_SECTIONS)[number];

/** The sections a description should hold; Details is there only when there is more to say. */
const NEEDED: readonly DescriptionSection[] = ['What', 'Why', 'Done when'];

/** `Proof:` opens Done when too: it is what the register's descriptions already called the proof before the shape. */
const LABELS: ReadonlyMap<string, DescriptionSection> = new Map([
  ['what', 'What'],
  ['why', 'Why'],
  ['done when', 'Done when'],
  ['proof', 'Done when'],
  ['details', 'Details'],
]);

/**
 * A label opens a section only at the start of the text, of a line, or of a sentence, so a colon later in a sentence
 * ("we asked why: ...") stays text.
 */
const LABEL = /(^|\n|[.;!?]\s+)[ \t]*(what|why|done when|proof|details)[ \t]*:[ \t]*/giu;

export interface DescriptionShape {
  /** Each section the text holds, in {@link DESCRIPTION_SECTIONS} order; empty when no label opens one. */
  readonly sections: ReadonlyArray<{ readonly name: DescriptionSection; readonly text: string }>;
  /** The needed sections the text lacks, in order. */
  readonly missing: readonly DescriptionSection[];
}

/**
 * Splits a description into its sections. Text before the first label is the What when no `What:` label is given,
 * else it opens the Details; a section labelled twice keeps both texts, one line each.
 */
export function descriptionShape(description: string): DescriptionShape {
  const found = new Map<DescriptionSection, string[]>();
  const put = (name: DescriptionSection, text: string): void => {
    const trimmed = text.trim();
    if (trimmed !== '') {
      found.set(name, [...(found.get(name) ?? []), trimmed]);
    }
  };
  const starts = [...description.matchAll(LABEL)].map((match) => {
    const boundary = match[1] ?? '';
    const name = LABELS.get((match[2] ?? '').toLowerCase().replace(/\s+/gu, ' '));
    return { at: match.index + boundary.length, after: match.index + match[0].length, name };
  });
  const lead = description.slice(0, starts[0]?.at ?? description.length);
  starts.forEach((start, index) => {
    if (start.name !== undefined) {
      put(start.name, description.slice(start.after, starts[index + 1]?.at ?? description.length));
    }
  });
  if (starts.length > 0) {
    const labelledWhat = found.has('What');
    const rest = found.get('Details') ?? [];
    found.delete('Details');
    put(labelledWhat ? 'Details' : 'What', lead);
    for (const text of rest) {
      put('Details', text);
    }
  } else {
    put('What', lead);
  }
  const sections = starts.length === 0 ? [] : DESCRIPTION_SECTIONS.flatMap((name) => {
    const texts = found.get(name);
    return texts === undefined ? [] : [{ name, text: texts.join('\n') }];
  });
  return { sections, missing: NEEDED.filter((name) => !found.has(name)) };
}

/** The template a NOTE names, so the writer sees the whole shape at once. */
export const DESCRIPTION_TEMPLATE = 'What: <one plain sentence> Why: <what it is for> Done when: <the proof> Details: <the rest, ids and keys each with a few words saying what they are>';

/**
 * The note add and update print for a description that lacks a needed section, naming those sections and the shape;
 * undefined when it holds them all. `id` names the task, empty on a dry run.
 */
export function descriptionShapeNote(id: string, description: string): string | undefined {
  const { missing } = descriptionShape(description);
  if (missing.length === 0) {
    return undefined;
  }
  return `${id === '' ? 'the' : `${id}'s`} description lacks ${missing.join(', ')}: write it as ${DESCRIPTION_TEMPLATE} (teamrig update <id> --description "..")`;
}

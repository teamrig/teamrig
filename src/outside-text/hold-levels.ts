import type { Flag, FlagKind } from './flags.ts';

/**
 * What each finding does to the text it is in. `hold`: the text is kept from the sessions until a maintainer has cleared
 * it, as it hides something from its readers or offers them code to run. `note`: the text is shown with its flag, as
 * honest texts hold these often.
 */
const LEVELS: Readonly<Record<FlagKind, 'hold' | 'note'>> = {
  unseen: 'hold',
  repository: 'hold',
  package: 'hold',
  'piped-download': 'hold',
  link: 'note',
  assistant: 'note',
  urgency: 'note',
  license: 'note',
  collapsed: 'note',
  'image-text': 'note',
};

/** Whether a text with these flags is held back: one finding that holds is enough. */
export function holdsBack(flags: readonly Flag[]): boolean {
  return flags.some(({ kind }) => LEVELS[kind] === 'hold');
}

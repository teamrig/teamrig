import { DOCUMENTS, type DocumentName } from './envelope.ts';
import { EVENTS, type EventName } from './events.ts';
import { INTERFACE_MAJOR, INTERFACE_VERSION } from './version.ts';

/** The interface versions a core serves, both ends included: every minor of its major up to its own. */
export interface SpokenRange {
  readonly oldest: string;
  readonly newest: string;
}

/**
 * What a core can do for a front end, which builds its navigation from it: a screen whose document or act is not named
 * here is not shown. It only tells; whether an act is allowed is decided when the act comes in.
 */
export interface FeaturesAnswer {
  readonly interface: string;
  readonly message: 'features';
  readonly speaks: SpokenRange;
  readonly documents: readonly DocumentName[];
  readonly events: readonly EventName[];
  /** The commands an act may name, by their words (`inbox add`); empty on a core or a route that takes no act. */
  readonly acts: readonly string[];
}

/** This core's features, with the acts its route takes. */
export function featuresAnswer(acts: readonly string[]): FeaturesAnswer {
  return {
    interface: INTERFACE_VERSION,
    message: 'features',
    speaks: { oldest: `${INTERFACE_MAJOR}.0`, newest: INTERFACE_VERSION },
    documents: DOCUMENTS,
    events: EVENTS,
    acts,
  };
}

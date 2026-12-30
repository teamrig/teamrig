import type { ConnectorGroup } from '../feature.ts';

/** What a social connector, a network the team's public posts go out on, is asked for (#3933). */
export const SOCIAL_FEATURES = {
  'social.publish': { kind: 'social', doc: 'a public post sent once, its text as approved, its address on the network given back', byDefault: 'on' },
  'social.check': { kind: 'social', doc: "the network's own answer on whether the saved key works, and whose account it posts as", byDefault: 'on' },
  'social.media': { kind: 'social', doc: 'pictures posted with their alt text, handed over as bytes, never fetched from an address', byDefault: 'on' },
  'social.fits': { kind: 'social', doc: "what stops a post from fitting the network's limits, told before anyone is asked to approve it", byDefault: 'on' },
} as const satisfies ConnectorGroup<'social'>;

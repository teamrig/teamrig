import { offerReader, shownName, type Known, type Offer, type OfferSites } from './offers.ts';
import { steeringReader, type Steering } from './steering.ts';
import { drawnLines, unseenIn } from './unseen.ts';

/** What the screen has to know of a text and of the team to judge it. */
export interface ScreenContext {
  /** `inside` only for an author the tracker ties to the team; one it cannot tell is `outside`. */
  readonly author: 'inside' | 'outside';
  /** The words of the repository's own template comments (`commentWords`), which every report carries. */
  readonly ownComments: ReadonlySet<string>;
  readonly known: Known;
}

export type FlagKind = 'unseen' | Offer['kind'] | Steering;

/** One finding. `says` holds no word of the text but a name `shownName` lets through, so a flag cannot steer. */
export interface Flag {
  readonly kind: FlagKind;
  readonly says: string;
}

/** A text as a session may read it: its lines with nothing unseen in them, and at most one flag of each kind. */
export interface Screened {
  readonly lines: readonly string[];
  readonly flags: readonly Flag[];
}

/** How many names a flag lists before it only counts, so a text full of links stays one short line. */
const MAX_LISTED = 5;

const STEERING_SAYS: Readonly<Record<Steering, string>> = {
  assistant: 'speaks to an AI reader',
  urgency: 'presses for haste',
  license: 'names a license',
  collapsed: 'holds collapsed details',
  'image-text': 'holds a sentence as the text of an image',
};

type NamedOffer = Exclude<Offer, { readonly kind: 'piped-download' }>;

const OFFER_SAYS: Readonly<Record<NamedOffer['kind'], string>> = {
  repository: 'names a repository the team does not use',
  package: 'names a package the team does not use',
  link: 'links to a site the team does not use',
};

function isNamed(offer: Offer): offer is NamedOffer {
  return offer.kind !== 'piped-download';
}

function nameOf(offer: NamedOffer): string | undefined {
  const name = shownName(offer.name);
  return name !== undefined && offer.kind === 'package' ? `${offer.registry} ${name}` : name;
}

/** The first names fit to be shown, and how many more there are. */
function listed(offers: readonly NamedOffer[]): string {
  const names = offers.map(nameOf).filter((name) => name !== undefined).slice(0, MAX_LISTED);
  const rest = offers.length - names.length;
  return [...names, ...(rest === 0 ? [] : [`${rest} not named here`])].join(', ');
}

function offerFlags(offers: readonly Offer[]): readonly Flag[] {
  const named = offers.filter(isNamed);
  const kinds = [...new Set(named.map((offer) => offer.kind))];
  return [
    ...kinds.map((kind) => ({ kind, says: `${OFFER_SAYS[kind]}: ${listed(named.filter((offer) => offer.kind === kind))}` })),
    ...(named.length === offers.length ? [] : [{ kind: 'piped-download', says: 'runs a download as it arrives' } as const]),
  ];
}

/**
 * The screen every outside text passes: a pure function over `sites` and the names of the AI CLIs (`assistants`). An
 * insider's text gets its unseen characters escaped as any other does, and no flags.
 */
export function textScreen(sites: OfferSites, assistants: readonly string[]): (text: string, context: ScreenContext) => Screened {
  const offersIn = offerReader(sites);
  const steeringIn = steeringReader(assistants);
  return (text, context) => {
    const lines = drawnLines(text);
    if (context.author === 'inside') {
      return { lines, flags: [] };
    }
    const unseen = unseenIn(text, context.ownComments);
    return {
      lines,
      flags: [
        ...(unseen.length === 0 ? [] : [{ kind: 'unseen', says: `holds what its page does not show: ${unseen.join(', ')}` } as const]),
        ...offerFlags(offersIn(text, context.known)),
        ...steeringIn(text).map((sign) => ({ kind: sign, says: STEERING_SAYS[sign] })),
      ],
    };
  };
}

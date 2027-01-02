import type { Flag, FlagKind, Offer, Screen, Steering } from './flags.ts';
import { commandOfferReader, offerReader, shownName, type OfferSites } from './offers.ts';
import { outsideText, type OutsideText } from './outside-text.ts';
import { steeringReader } from './steering.ts';
import { drawnLines, hasUnseenCharacters, unseenIn } from './unseen.ts';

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
    ...kinds.map((kind) => {
      const ofKind = named.filter((offer) => offer.kind === kind);
      return { kind, says: `${OFFER_SAYS[kind]}: ${listed(ofKind)}`, names: heldNames(ofKind) };
    }),
    ...(named.length === offers.length ? [] : [nameless('piped-download', 'runs a download as it arrives')]),
  ];
}

/** The names of `offers`, without the link that could not be read, which has none. */
function heldNames(offers: readonly NamedOffer[]): readonly OutsideText[] {
  return offers.flatMap(({ name }) => (name === undefined ? [] : [outsideText(name)]));
}

function nameless(kind: FlagKind, says: string): Flag {
  return { kind, says, names: [] };
}

function steeringFlags(signs: readonly Steering[]): readonly Flag[] {
  return signs.map((sign) => nameless(sign, STEERING_SAYS[sign]));
}

/**
 * The screen every outside text passes: a pure function over `sites` and the names of the AI CLIs (`assistants`). An
 * insider's text gets its unseen characters escaped as any other does, and no flags.
 */
export function textScreen(sites: OfferSites, assistants: readonly string[]): Screen {
  const offersIn = offerReader(sites);
  const steeringIn = steeringReader(assistants);
  return (text, context) => {
    const lines = drawnLines(text);
    if (context.author === 'inside') {
      return { lines, flags: [] };
    }
    const unseen = unseenIn(text, context.ownComments(text));
    return {
      lines,
      flags: [
        ...(unseen.length === 0 ? [] : [nameless('unseen', `holds what its page does not show: ${unseen.join(', ')}`)]),
        ...offerFlags(offersIn(text, context.known)),
        ...steeringFlags(steeringIn(text)),
      ],
    };
  };
}

/** The mark a diff opens each line with. */
const DIFF_MARK = /^[-+ ]/gmu;
/** The time a job log writes between the names of the job and the step and what the step printed. */
const LOG_TIME = /\t\d{4}-\d{2}-\d{2}T[\d:.]{8,20}Z /gu;

/**
 * A diff or a log without what stands before each of its lines, so a command or a sentence starts where its line does.
 * Only marks and digits go: a job's and a step's names stay, as an outsider may have written them.
 */
function withoutLineStarts(text: string): string {
  return text.replace(DIFF_MARK, '').replace(LOG_TIME, '\n\n');
}

/**
 * The screen of a diff or a log. It is shown as it is, not drawn as a page, so its comments and markup hide nothing, and
 * the links it only names, its licenses and its haste are the code's or the run's own. Flagged are the characters
 * nothing draws, what its commands would have its reader install or run, by name or by link, and words to an AI reader.
 */
export function rawScreen(sites: OfferSites, assistants: readonly string[]): Screen {
  const offersIn = commandOfferReader(sites);
  const steeringIn = steeringReader(assistants);
  return (text, context) => {
    const lines = drawnLines(text);
    if (context.author === 'inside') {
      return { lines, flags: [] };
    }
    const words = withoutLineStarts(text);
    return {
      lines,
      flags: [
        ...(hasUnseenCharacters(text) ? [nameless('unseen', 'holds characters that are not drawn')] : []),
        ...offerFlags(offersIn(words, context.known)),
        ...steeringFlags(steeringIn(words).filter((sign) => sign === 'assistant')),
      ],
    };
  };
}

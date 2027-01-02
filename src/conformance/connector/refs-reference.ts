import type { IssueTarget } from '../../plugin-api/index.ts';
import type { RefsSubject, RefsWorld } from './refs.ts';

/** The ways a reference connector's names can be told to lie, each one a mistake a real adapter could make. */
export const REFS_LIES = ['losesNumber', 'losesPlace', 'anyPrefix', 'noPrefix', 'itemAsPlace', 'namesStrangers', 'onePage'] as const;
export type RefsLie = (typeof REFS_LIES)[number];

/** How a reference connector's names depart from honest ones. */
export interface RefsOptions {
  /**
   * losesNumber: reads every ref as item 1. losesPlace: reads every address as another place. anyPrefix: reads a name
   * whatever its prefix. noPrefix: reads a name that has none. itemAsPlace: reads an item's ref as its place's address.
   * namesStrangers: names a place that is not its own. onePage: gives every item the page of the place.
   */
  readonly lies?: readonly RefsLie[];
}

const WORLD: RefsWorld = { refPrefix: 'ref:', repo: 'acme/app', stranger: 'other/app' };
const ITEM = /^([^#]+)#([1-9][0-9]*)$/;

/**
 * A connector's names held in memory, doing what the contract asks: what the kit's own spec runs the cases against.
 * Its lies make it wrong one way at a time, so a spec can show which case catches which.
 */
export function referenceRefs(options: RefsOptions = {}): RefsSubject {
  const lies = new Set(options.lies ?? []);
  const holds = (repo: string): boolean => repo === WORLD.repo || lies.has('namesStrangers');

  /** The name past its prefix; undefined when it is not the connector's to read. */
  const nameIn = (text: string): string | undefined => {
    if (text.startsWith(WORLD.refPrefix)) {
      return text.slice(WORLD.refPrefix.length);
    }
    const colon = text.indexOf(':');
    if (colon === -1) {
      return lies.has('noPrefix') ? text : undefined;
    }
    return lies.has('anyPrefix') ? text.slice(colon + 1) : undefined;
  };

  const itemIn = (text: string): IssueTarget | undefined => {
    const match = ITEM.exec(nameIn(text) ?? '');
    return match?.[1] !== WORLD.repo ? undefined : { repo: WORLD.repo, number: lies.has('losesNumber') ? 1 : Number(match[2]) };
  };

  const placeIn = (text: string): string | undefined => {
    const isPlace = nameIn(text) === WORLD.repo || (lies.has('itemAsPlace') && itemIn(text) !== undefined);
    return isPlace ? (lies.has('losesPlace') ? WORLD.stranger : WORLD.repo) : undefined;
  };

  return {
    world: WORLD,
    port: {
      refs: {
        refOf: ({ repo, number }) => (holds(repo) ? `${WORLD.refPrefix}${repo}#${String(number)}` : undefined),
        parseRef: itemIn,
        pageOf: ({ repo, number }) => (holds(repo) ? `https://tracker.example/${repo}/issues${lies.has('onePage') ? '' : `/${String(number)}`}` : undefined),
      },
      places: {
        addressOf: (repo) => (holds(repo) ? `${WORLD.refPrefix}${repo}` : undefined),
        parseAddress: placeIn,
      },
    },
  };
}

/** A liar that makes every mistake of the names at once. */
export function yesRefs(): RefsSubject {
  return referenceRefs({ lies: REFS_LIES });
}

/** A liar that claims the names and can do none of it: it names nothing and reads nothing. */
export function nothingRefs(): RefsSubject {
  const none = (): undefined => undefined;
  return { world: WORLD, port: { refs: { refOf: none, parseRef: none, pageOf: none }, places: { addressOf: none, parseAddress: none } } };
}

import type { ConfigReport, JsonRecord } from '../../../plugin-api/index.ts';

/** Who sees a post without following the account: everyone and in the public lists, or everyone who finds its page. */
export const VISIBILITIES = ['public', 'unlisted'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** The longest text a server takes unless its admin raised it. */
export const DEFAULT_MAX_CHARACTERS = 500;

/** The Mastodon connector's section of the team config (`connectors.mastodon`), its instance left out: core reads that. */
export interface MastodonConfig {
  readonly visibility: Visibility;
  /** The posts' language as ISO 639-1 writes it (`en`); undefined leaves it to the account's own setting. */
  readonly language: string | undefined;
  readonly maxCharacters: number;
}

/** The section's keys, each beside the line the declaration says of it. */
export const CONFIG_KEYS = {
  instance: "the host of the server the team's account lives on (social.example); a changed host asks for a key of its own",
  visibility: 'who sees a post: public (the default), or unlisted, which keeps it out of the public lists',
  language: "the language the posts are written in, two letters (en); without it, the account's own setting",
  maxCharacters: `the longest post the server takes, ${DEFAULT_MAX_CHARACTERS} unless its admin raised it`,
} as const;

function isVisibility(value: unknown): value is Visibility {
  return VISIBILITIES.some((visibility) => visibility === value);
}

function shown(value: unknown): string {
  return JSON.stringify(value);
}

function visibilityOf(value: unknown, report: ConfigReport): Visibility {
  if (value === undefined || isVisibility(value)) {
    return value ?? 'public';
  }
  report('visibility', `must be one of ${VISIBILITIES.join(', ')}, not ${shown(value)}`);
  return 'public';
}

function languageOf(value: unknown, report: ConfigReport): string | undefined {
  if (value === undefined || (typeof value === 'string' && /^[a-z]{2}$/.test(value))) {
    return value;
  }
  report('language', `must be a language's two letters in lower case (en), not ${shown(value)}`);
  return undefined;
}

function maxCharactersOf(value: unknown, report: ConfigReport): number {
  if (value === undefined || (typeof value === 'number' && Number.isInteger(value) && value > 0)) {
    return value ?? DEFAULT_MAX_CHARACTERS;
  }
  report('maxCharacters', `must be a whole number above 0, not ${shown(value)}`);
  return DEFAULT_MAX_CHARACTERS;
}

/** Reads the section as the team's JSON holds it. Total: a wrong key is reported and reads as if it were left out. */
export function parseMastodonConfig(section: JsonRecord, report: ConfigReport): MastodonConfig {
  return {
    visibility: visibilityOf(section['visibility'], report),
    language: languageOf(section['language'], report),
    maxCharacters: maxCharactersOf(section['maxCharacters'], report),
  };
}

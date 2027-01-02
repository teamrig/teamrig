import type { OutsideText } from './outside-text.ts';

/**
 * What the screen of outside text is told and what it finds: types alone, so the gateway and what loads it reach none of
 * the screen's own code, which needs Node.
 */

/** Where a package comes from; `plugin` is an AI CLI's own plugins, extensions and skills. */
export type Registry = 'npm' | 'pypi' | 'crates' | 'go' | 'rubygems' | 'homebrew' | 'docker' | 'plugin';

/** What a link names on a site that holds repositories or package pages; a repository's name starts with its host. */
export type SiteName =
  | { readonly kind: 'repository'; readonly name: string }
  | { readonly kind: 'package'; readonly registry: Registry; readonly name: string };

/** A link's name is its host alone, undefined when the link cannot be read. */
export type Offer = SiteName | { readonly kind: 'link'; readonly name: string | undefined } | { readonly kind: 'piped-download' };

/** Signs that a text tries to steer its reader: each may be honest, so each is worth a look and proves nothing. */
export type Steering = 'assistant' | 'urgency' | 'license' | 'collapsed' | 'image-text';

/** What the team already uses, so a mention of it is no offer. */
export interface Known {
  /** `name` starts with its host: `host/owner/name`. */
  repository(name: string): boolean;
  package(registry: Registry, name: string): boolean;
  /** A link that names no repository and no package. */
  link(url: URL): boolean;
}

/** The words of the comments that are no hidden text in `text`, told by the text itself, as a stamp names the team that wrote it. */
export type OwnComments = (text: string) => ReadonlySet<string>;

/** What the screen has to know of a text and of the team to judge it. */
export interface ScreenContext {
  /** `inside` only for an author the tracker ties to the team; one it cannot tell is `outside`. */
  readonly author: 'inside' | 'outside';
  /** The words (`commentWords`) of the comments a text may carry unflagged: a template's own, or teamrig's stamp. */
  readonly ownComments: OwnComments;
  readonly known: Known;
}

export type FlagKind = 'unseen' | Offer['kind'] | Steering;

/** One finding. `says` holds no word of the text but a name `shownName` lets through, so a flag cannot steer. */
export interface Flag {
  readonly kind: FlagKind;
  readonly says: string;
  /** Every name the finding is of, those `says` leaves out too; held, as its author chose each. None for a finding of no name. */
  readonly names: readonly OutsideText[];
}

/** A text as a session may read it: its lines with nothing unseen in them, and at most one flag of each kind. */
export interface Screened {
  readonly lines: readonly string[];
  readonly flags: readonly Flag[];
}

export type Screen = (text: string, context: ScreenContext) => Screened;

/** The screen of a text people write to be read, and that of a diff or a log (`raw`). */
export type Screens = Readonly<Record<'text' | 'raw', Screen>>;

/** What a command printed: a text to read, JSON its caller asked for, or a diff or a log as it is. */
export type OutputForm = 'json' | keyof Screens;

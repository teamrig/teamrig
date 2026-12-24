import type { JsonRecord } from '../../core/guards.ts';

/** Which projects an install serves: every one, the project at `path` only, or none the core knows of. */
export type InstallReach =
  | { readonly kind: 'every project' }
  | { readonly kind: 'project'; readonly path: string }
  | { readonly kind: 'unknown' };

/** One install of a plugin, as the host's plugin list records it. */
export interface PluginInstall {
  /** The host's own name for the install, the key its settings turn the plugin on or off by. */
  readonly key: string;
  readonly plugin: string;
  readonly marketplace: string;
  readonly reach: InstallReach;
  /** The folder the install runs from. */
  readonly installPath: string;
  /** The version the list names; empty when it names none. */
  readonly version: string;
  /** What tells two installs of one version apart, such as the commit they came from; empty when the list names none. */
  readonly revision: string;
}

/**
 * Where a marketplace lives: a folder on this machine (`directory`), read in place, or a git repository the host
 * cloned to `installLocation`, whose `origin` is asked for its newest commit.
 */
export type MarketplaceSource =
  | { readonly kind: 'directory'; readonly path: string }
  | { readonly kind: 'clone'; readonly installLocation: string };

/**
 * The branch or tag a cloned marketplace follows: `ref` undefined for the repository's default branch. Its own record
 * so a marketplace that follows none reads apart from one the list does not hold.
 */
export interface MarketplaceRef {
  readonly ref: string | undefined;
}

/** A change of the branch a marketplace follows: the settings to write and the host program's steps, in order. */
export interface ChannelPlan {
  /** The user settings to write first; undefined when they name no source for the marketplace, or already this ref. */
  readonly settings: JsonRecord | undefined;
  /** The ref the marketplace follows before the change and after it; undefined for the default branch. */
  readonly before: string | undefined;
  readonly after: string | undefined;
  /** The arguments to the host's program, one run each in order; none when the marketplace already follows `after`. */
  readonly steps: readonly (readonly string[])[];
}

/** A plan, or why the marketplace cannot follow another branch: a problem the core words as a refusal. */
export type ChannelAnswer = { readonly ok: true; readonly value: ChannelPlan } | { readonly ok: false; readonly problem: string };

/**
 * Whether the host updates a marketplace's plugins by itself: `chosen` where the person's settings or the host's list
 * already say so, on or off, which teamrig never changes; `other source` where nobody chose and the marketplace comes
 * from anywhere but the repository asked for, which is never turned on; else the whole user settings to `write`, which
 * turn it on.
 */
export type MarketplaceAutoUpdate =
  | { readonly kind: 'chosen'; readonly on: boolean }
  | { readonly kind: 'other source' }
  | { readonly kind: 'write'; readonly settings: JsonRecord };

/**
 * The host's plugin store: the plugin list and the marketplace list it keeps in its plugins folder, the cache its
 * installs run from, and the commands that update a plugin. The core reads the files and runs the commands; this port
 * only names them and reads their content. Nothing here may import from Node: the in-tab mod reads the list with it.
 */
export interface HostPlugin {
  /** The plugin list's file name, in the plugins folder. */
  readonly listFile: string;
  /** The marketplace list's file name, beside the plugin list; an update rewrites it as it ends. */
  readonly marketplacesFile: string;
  /**
   * The word a hook command in an install's own hooks file names that install's folder by, before the host expands it:
   * a script the hooks run is this word, a slash, then its path in the folder.
   */
  readonly rootVariable: string;
  /**
   * Every install the plugin list holds, in its order. Undefined for a text of another shape, an install of another
   * shape included, so a file mid-write or of another version reads as none.
   */
  installs(listText: string): readonly PluginInstall[] | undefined;
  /** Where the marketplace `name` lives, from the marketplace list; undefined when it is not listed or of another shape. */
  marketplaceSource(marketplacesText: string, name: string): MarketplaceSource | undefined;
  /** The plugins folder of a plugin run from the host's cache, read from its root; undefined for one run from elsewhere. */
  pluginsFolderOf(pluginRoot: string): string | undefined;
  /** Whether a folder is the `bin` folder of an install in the host's cache, which the host puts on its shell's PATH. */
  isCacheBin(folder: string): boolean;
  /** The arguments to the host's program, one run each in order, that update `plugin` from `marketplace`. */
  updateSteps(plugin: string, marketplace: string): readonly (readonly string[])[];
  /**
   * The arguments to the host's program, one run each in order, that install `plugin` from `marketplace` for every
   * project. The marketplace comes first: added from `repository` (an `owner/name` on GitHub) when the marketplace list
   * does not hold it yet, refreshed when the list holds a clone of it, which may be older than the plugin. Optional:
   * without it the core installs no plugin into this host.
   */
  installSteps?(marketplacesText: string, plugin: string, marketplace: string, repository: string): readonly (readonly string[])[];
  /**
   * The arguments to the host's program, one run each in order, that uninstall `plugin`, installed from `marketplace`
   * for every project. Optional: without it the core uninstalls no plugin from this host, such as one under its old name.
   */
  uninstallSteps?(plugin: string, marketplace: string): readonly (readonly string[])[];
  /**
   * The name the marketplace list holds for a clone of the first of `repositories` (each an `owner/name` on GitHub) it
   * has one of; undefined when it has none. A machine keeps the name a marketplace had when it was added, so neither
   * its catalog's name today nor one repository tells it. Optional: without it the core goes by the catalog's name.
   */
  marketplaceFrom?(marketplacesText: string, repositories: readonly string[]): string | undefined;
  /** The ref the cloned marketplace `name` follows; undefined when it is not listed, not a git clone, or of another shape. */
  marketplaceRef(marketplacesText: string, name: string): MarketplaceRef | undefined;
  /**
   * How `marketplace`, a git clone, comes to follow `ref` (undefined: its default branch) and `plugin` is reinstalled
   * from it: the user settings' own entry for the marketplace, when they hold one, gets the same ref, since the host
   * refuses a source its settings name otherwise. Refused for a marketplace not listed or not a git clone.
   */
  channelPlan(settings: JsonRecord, marketplacesText: string, plugin: string, marketplace: string, ref: string | undefined): ChannelAnswer;
  /**
   * How `marketplace` comes to be updated by the host itself, read from the person's user settings and the marketplace
   * list. It is turned on only for a git clone of `repository` (`owner/name`, as `installSteps` takes it), at any ref,
   * in the list and in the settings where they name a source of their own: another one under the same name, a fork or a
   * mirror, would be pulled unattended. Undefined for one not listed, and for settings of a shape teamrig does not know,
   * which are left alone. Optional: without it the host updates no marketplace by itself.
   */
  autoUpdatePlan?(settings: JsonRecord, marketplacesText: string, marketplace: string, repository: string): MarketplaceAutoUpdate | undefined;
}

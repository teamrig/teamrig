/**
 * Why the update check read no published version of an installed plugin (T5376). Without it "could not read" looks the
 * same as "no update": the check keeps one of these codes per install in check.json, and `doctor` words it. A code, not
 * a sentence, so a kept file never holds wording a later teamrig changed.
 */

/**
 * - `marketplace-unknown`: the host's marketplace list does not name the plugin's marketplace;
 * - `no-clone-address`: the host's clone of the marketplace names no `origin` to ask;
 * - `no-repository`: the bare repository teamrig asks through could not be made;
 * - `not-asked`: git got no answer from the repository (offline, no access, its time limit);
 * - `no-marketplace-file`: the marketplace holds no marketplace.json;
 * - `not-listed`: the marketplace does not list the plugin, or from a kind of source teamrig does not read;
 * - `branch-missing`: the repository answered, without the branch to read;
 * - `no-version`: the plugin's plugin.json is missing, or names no release version.
 */
export const UNREAD_REASONS = [
  'marketplace-unknown',
  'no-clone-address',
  'no-repository',
  'not-asked',
  'no-marketplace-file',
  'not-listed',
  'branch-missing',
  'no-version',
] as const;

export type UnreadReason = (typeof UNREAD_REASONS)[number];

/** The reason of each plugin of one marketplace whose version was not read. */
export type UnreadPlugins = Readonly<Record<string, UnreadReason>>;

export function isUnreadReason(value: unknown): value is UnreadReason {
  return UNREAD_REASONS.some((reason) => reason === value);
}

/** One `reason` for every one of `plugins`, as when their whole marketplace could not be read. */
export function unreadAll(plugins: readonly string[], reason: UnreadReason): UnreadPlugins {
  return Object.fromEntries(plugins.map((plugin) => [plugin, reason]));
}

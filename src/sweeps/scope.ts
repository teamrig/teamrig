/**
 * What a watch role's sweep reads (#2325, `watchRoles.<role>.scope`): `mine`, the items assigned to, written by or
 * mentioning the user's own accounts; `team`, the items a task of the team holds and the trackers the team imports;
 * `subtree`, the team's and its child teams'; `all`, every item the connector can read.
 */
export const WATCH_SCOPE_WORDS = ['mine', 'team', 'subtree', 'all'] as const;

export type WatchScopeWord = (typeof WATCH_SCOPE_WORDS)[number];

/** A scope word, or the repositories or projects a sweep reads by name. */
export type WatchScope = WatchScopeWord | { readonly repos: readonly string[] } | { readonly projects: readonly string[] };

/** `mine` keeps a new team's first sweep small (#2325, Agreed 11-25). */
export const DEFAULT_WATCH_SCOPE: WatchScope = 'mine';

export function isWatchScopeWord(text: string): text is WatchScopeWord {
  return WATCH_SCOPE_WORDS.some((word) => word === text);
}

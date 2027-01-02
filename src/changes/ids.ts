/**
 * The change sources this teamrig has, in the order their entries win when two name one change: what a project wrote
 * for its readers first (its notes, changesets, a changelog kept by hand), then its register, then what is drawn from
 * commits (release-please's changelog, the bare commits). The config's `changes.sources` names them; the registry
 * (registry.ts) holds one source per id, which its spec checks.
 */
export const CHANGE_SOURCE_IDS = ['notes', 'changesets', 'keep-a-changelog', 'register', 'release-please', 'git'] as const;

export type ChangeSourceId = (typeof CHANGE_SOURCE_IDS)[number];

export function isChangeSourceId(text: string): text is ChangeSourceId {
  return CHANGE_SOURCE_IDS.some((id) => id === text);
}

import { CHANGE_SOURCE_IDS } from './ids.ts';
import type { ChangeSource } from './source.ts';
import { CHANGESETS_SOURCE } from './sources/changesets.ts';
import { GIT_SOURCE } from './sources/git.ts';
import { KEEP_A_CHANGELOG_SOURCE } from './sources/keep-a-changelog.ts';
import { NOTES_SOURCE } from './sources/notes.ts';
import { REGISTER_SOURCE } from './sources/register.ts';
import { RELEASE_PLEASE_SOURCE } from './sources/release-please.ts';

const BY_ID: Readonly<Record<(typeof CHANGE_SOURCE_IDS)[number], ChangeSource>> = {
  notes: NOTES_SOURCE,
  changesets: CHANGESETS_SOURCE,
  'keep-a-changelog': KEEP_A_CHANGELOG_SOURCE,
  register: REGISTER_SOURCE,
  'release-please': RELEASE_PLEASE_SOURCE,
  git: GIT_SOURCE,
};

/** Every change source, in `CHANGE_SOURCE_IDS` order. */
export const CHANGE_SOURCES: readonly ChangeSource[] = CHANGE_SOURCE_IDS.map((id) => BY_ID[id]);

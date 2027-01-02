import { join } from 'node:path';
import type { ChangeSource } from '../source.ts';
import { readMarkdownChangelog } from './markdown.ts';
import { RELEASE_PLEASE_MANIFEST } from './release-please.ts';
import { readFailure } from './shared.ts';
import { WHOLE_FILE_CAPABILITIES, changeReadOf } from './to-entry.ts';

export const KEEP_A_CHANGELOG_FILE = 'CHANGELOG.md';

/**
 * A Keep a Changelog `CHANGELOG.md` at the project's root (T3426). release-please writes that file too, so with its
 * manifest present the file belongs to the release-please source and this one does not apply: each entry once.
 */
export const KEEP_A_CHANGELOG_SOURCE: ChangeSource = {
  id: 'keep-a-changelog',
  capabilities: WHOLE_FILE_CAPABILITIES,
  async detect({ files, project }) {
    const [changelog, manifest] = await Promise.all([files.stamp(join(project, KEEP_A_CHANGELOG_FILE)), files.stamp(join(project, RELEASE_PLEASE_MANIFEST))]);
    return changelog !== undefined && manifest === undefined;
  },
  async read({ files, project }) {
    try {
      const text = await files.read(join(project, KEEP_A_CHANGELOG_FILE));
      return changeReadOf(text === undefined ? { changes: [], warnings: [] } : readMarkdownChangelog(text, KEEP_A_CHANGELOG_FILE, 'keep-a-changelog'));
    } catch (error) {
      return readFailure(error);
    }
  },
};

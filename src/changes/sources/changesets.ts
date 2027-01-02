import { join } from 'node:path';
import type { ChangeSource } from '../source.ts';
import { namedIn } from '../subject.ts';
import type { SourceRead } from './entry.ts';
import { readFailure } from './shared.ts';
import { WHOLE_FILE_CAPABILITIES, changeReadOf, joinReads } from './to-entry.ts';

/**
 * One changesets file (T3426): `.changeset/<name>.md`, front matter naming each package and its bump, then the
 * summary. A changeset is pending, so it has no version or day yet. An empty changeset (no package, no summary) is
 * the tool's own "no release needed" and reads as nothing; a file with no front matter or a line it cannot read is a
 * warning naming the file and the line.
 */

const BUMPS = ['none', 'patch', 'minor', 'major'] as const;

type Bump = (typeof BUMPS)[number];

function isBump(text: string): text is Bump {
  return BUMPS.some((bump) => bump === text);
}

const PACKAGE_LINE = /^\s*(?:"([^"]+)"|'([^']+)'|([^\s:"']+))\s*:\s*(\S+)\s*$/;

export function readChangeset(text: string, origin: string): SourceRead {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines[0]?.trim() !== '---') {
    return { changes: [], warnings: [`${origin}: no front matter (a "---" first line naming each package and its bump), so it is left out`] };
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (end === -1) {
    return { changes: [], warnings: [`${origin}: its front matter has no closing "---", so it is left out`] };
  }
  const warnings: string[] = [];
  const packages: string[] = [];
  let bump: Bump | undefined;
  lines.slice(1, end).forEach((line, index) => {
    if (line.trim() === '') {
      return;
    }
    const match = PACKAGE_LINE.exec(line);
    const name = match?.[1] ?? match?.[2] ?? match?.[3];
    const level = match?.[4];
    if (name === undefined || level === undefined || !isBump(level)) {
      warnings.push(`${origin}:${index + 2}: "${line.trim()}" is no package and bump (one of ${BUMPS.join(', ')}), so it is left out`);
      return;
    }
    packages.push(name);
    bump = bump === undefined || BUMPS.indexOf(level) > BUMPS.indexOf(bump) ? level : bump;
  });
  const summary = lines.slice(end + 1).join('\n').trim();
  if (summary === '') {
    if (packages.length > 0) {
      warnings.push(`${origin}: it bumps ${packages.join(', ')} but has no summary, so it is left out`);
    }
    return { changes: [], warnings };
  }
  const { taskIds, numbers } = namedIn(summary);
  return {
    changes: [{ source: 'changesets', version: undefined, date: undefined, kind: bump, text: summary, step: undefined, packages, refs: [...taskIds, ...numbers], origin }],
    warnings,
  };
}

export const CHANGESET_FOLDER = '.changeset';

/** The changeset files among the folder's entries, as repository paths: each `*.md` but the folder's README. */
export function changesetFilesOf(names: readonly string[]): readonly string[] {
  return names
    .filter((name) => name.endsWith('.md') && name.toLowerCase() !== 'readme.md')
    .sort()
    .map((name) => `${CHANGESET_FOLDER}/${name}`);
}

/** Pending changesets: each entry is unreleased, so it has no version and no day until the tool's release. */
export const CHANGESETS_SOURCE: ChangeSource = {
  id: 'changesets',
  capabilities: WHOLE_FILE_CAPABILITIES,
  async detect(deps) {
    const folder = join(deps.project, CHANGESET_FOLDER);
    return (await deps.files.stamp(join(folder, 'config.json'))) !== undefined || changesetFilesOf(await deps.files.list(folder)).length > 0;
  },
  async read({ files, project }) {
    try {
      const paths = changesetFilesOf(await files.list(join(project, CHANGESET_FOLDER)));
      const reads = await Promise.all(
        paths.map(async (path): Promise<SourceRead> => {
          const text = await files.read(join(project, path));
          // Taken by a release between the listing and the read: nothing pending in it any more.
          return text === undefined ? { changes: [], warnings: [] } : readChangeset(text, path);
        }),
      );
      return changeReadOf(joinReads(reads));
    } catch (error) {
      return readFailure(error);
    }
  },
};

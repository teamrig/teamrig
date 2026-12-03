import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandProblems } from './command-lines.ts';
import type { DocFile } from './doc-check.ts';

/**
 * Every skill, the plugin's and this repository's own, held to the CLI: a teamrig command line it shows runs a command
 * the CLI has, with flags that command takes, so a skill a session or a contributor follows never sends them to a
 * renamed or removed command.
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SKILL_FOLDERS = ['plugins/teamrig/skills', '.claude/skills'];

/** The markdown files of each skill folder under a root: the SKILL.md and its reference files. */
function skillFiles(root: string): DocFile[] {
  return readdirSync(join(ROOT, root), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((skill) =>
      readdirSync(join(ROOT, root, skill.name))
        .filter((name) => name.endsWith('.md'))
        .sort()
        .map((name) => {
          const path = `${root}/${skill.name}/${name}`;
          return { path, text: readFileSync(join(ROOT, path), 'utf8') };
        }),
    );
}

describe('the skills name only commands the CLI has', () => {
  const files = SKILL_FOLDERS.flatMap(skillFiles);

  it('reads the skills of both folders', () => {
    for (const folder of SKILL_FOLDERS) {
      assert.ok(files.some((file) => file.path.startsWith(`${folder}/`) && file.path.endsWith('/SKILL.md')), folder);
    }
  });

  it('shows only command lines the CLI reads, with flags their command takes', () => {
    assert.deepEqual(commandProblems(files), []);
  });
});

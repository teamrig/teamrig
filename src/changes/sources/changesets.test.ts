import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readChangeset } from './changesets.ts';

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('readChangeset', () => {
  it('reads a changeset as one pending change naming each package, its kind the largest bump', () => {
    assert.deepEqual(readChangeset(fixture('changeset.md'), '.changeset/brave-owls-sing.md'), {
      changes: [
        {
          source: 'changesets',
          version: undefined,
          date: undefined,
          kind: 'minor',
          text: 'Search results keep their filters when the page reloads.',
          step: undefined,
          packages: ['@acme/web', '@acme/core'],
          refs: [],
          origin: '.changeset/brave-owls-sing.md',
        },
      ],
      warnings: [],
    });
  });

  it('refers to the tasks and numbers its summary names', () => {
    assert.deepEqual(readChangeset('---\n"a": patch\n---\n\nClose the tab (T7), see #12.\n', '.changeset/a.md').changes[0]?.refs, ['T7', '#12']);
  });

  it('leaves out a front matter line with no known bump, with a warning naming its line, and keeps the rest', () => {
    // Git checks the fixture out with the platform's line ends, so the Windows ones are made here.
    const read = readChangeset(fixture('changeset-crlf-bad-bump.md').replace(/\r?\n/g, '\r\n'), '.changeset/a.md');
    assert.deepEqual(read.warnings, ['.changeset/a.md:2: ""@acme/web": huge" is no package and bump (one of none, patch, minor, major), so it is left out']);
    assert.deepEqual(read.changes.map((change) => [change.kind, change.packages, change.text]), [['major', ['@acme/api'], 'The API drops the v1 routes.']]);
  });

  it('reads an empty changeset, the tool\'s "no release needed", as nothing and no warning', () => {
    assert.deepEqual(readChangeset('---\n---\n', '.changeset/empty.md'), { changes: [], warnings: [] });
  });

  it('warns on a file with no front matter, an unclosed one or a bump with no summary', () => {
    assert.deepEqual(readChangeset('Just text.\n', '.changeset/x.md').warnings, ['.changeset/x.md: no front matter (a "---" first line naming each package and its bump), so it is left out']);
    assert.deepEqual(readChangeset('---\n"a": patch\n', '.changeset/x.md').warnings, ['.changeset/x.md: its front matter has no closing "---", so it is left out']);
    assert.deepEqual(readChangeset('---\n"a": patch\n---\n\n', '.changeset/x.md'), { changes: [], warnings: ['.changeset/x.md: it bumps a but has no summary, so it is left out'] });
  });
});

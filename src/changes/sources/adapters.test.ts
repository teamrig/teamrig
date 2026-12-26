import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Files } from '../../core/files.ts';
import { FaultyFiles } from '../../testing/faulty-files.ts';
import { MemoryFiles } from '../../testing/memory-files.ts';
import { CHANGE_PROJECT as PROJECT, changeDepsOf } from '../../testing/fake-change-git.ts';
import type { ChangeEntry, ChangeQuery, ChangeRead, ChangeSource } from '../source.ts';
import { changesetFilesOf, CHANGESETS_SOURCE } from './changesets.ts';
import { KEEP_A_CHANGELOG_SOURCE } from './keep-a-changelog.ts';
import { RELEASE_PLEASE_SOURCE } from './release-please.ts';

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
/** A file source reads its whole file whatever is asked; the core narrows. */
const EVERYTHING: ChangeQuery = { since: { version: undefined, at: undefined, ref: undefined }, until: undefined, file: undefined, area: undefined };

const detect = (source: ChangeSource, files: Files): Promise<boolean> => source.detect(changeDepsOf({ files }));
const read = (source: ChangeSource, files: Files): Promise<ChangeRead> => source.read(changeDepsOf({ files }), EVERYTHING);

function entriesOf(result: ChangeRead): readonly ChangeEntry[] {
  if (result.kind === 'failed') {
    assert.fail(result.error);
  }
  return result.entries;
}

describe('KEEP_A_CHANGELOG_SOURCE', () => {
  it('applies to a root CHANGELOG.md, but not beside a release-please manifest, whose file it is', async () => {
    assert.equal(await detect(KEEP_A_CHANGELOG_SOURCE, new MemoryFiles({ [`${PROJECT}/CHANGELOG.md`]: '' })), true);
    assert.equal(await detect(KEEP_A_CHANGELOG_SOURCE, new MemoryFiles({ [`${PROJECT}/CHANGELOG.md`]: '', [`${PROJECT}/.release-please-manifest.json`]: '{}' })), false);
    assert.equal(await detect(KEEP_A_CHANGELOG_SOURCE, new MemoryFiles()), false);
  });

  it('reads each entry with its release, day, kind and the file as its reference, the audience left to the lead', async () => {
    const entries = entriesOf(await read(KEEP_A_CHANGELOG_SOURCE, new MemoryFiles({ [`${PROJECT}/CHANGELOG.md`]: fixture('keep-a-changelog.md') })));
    assert.deepEqual(entries[1], {
      source: 'keep-a-changelog',
      version: '1.2.0',
      at: '2024-03-05',
      area: 'general',
      kind: 'feature',
      audience: 'lead',
      text: 'Export to CSV, with every column the table shows.',
      action: undefined,
      files: [],
      refs: ['CHANGELOG.md'],
    });
    assert.deepEqual(entries.map((entry) => entry.kind), ['feature', 'feature', 'feature', 'fix', 'behaviour']);
  });

  it('fails, naming why, on a changelog it can read nothing from, so it is never shown as an empty one', async () => {
    const result = await read(KEEP_A_CHANGELOG_SOURCE, new MemoryFiles({ [`${PROJECT}/CHANGELOG.md`]: '# Notes\n- a thing\n' }));
    assert.deepEqual(result, { kind: 'failed', error: 'CHANGELOG.md: no heading names a release (such as "## [1.2.0] - 2024-01-02"), so nothing is read' });
  });

  it('turns a disk error into a failed read, never a throw', async () => {
    const files = new FaultyFiles(new MemoryFiles({ [`${PROJECT}/CHANGELOG.md`]: fixture('keep-a-changelog.md') }));
    files.fail('read', join(PROJECT, 'CHANGELOG.md'), new Error('EACCES'));
    assert.deepEqual(await read(KEEP_A_CHANGELOG_SOURCE, files), { kind: 'failed', error: 'EACCES' });
  });
});

describe('CHANGESETS_SOURCE', () => {
  it('applies to a project with the changesets config or a pending changeset', async () => {
    assert.equal(await detect(CHANGESETS_SOURCE, new MemoryFiles({ [`${PROJECT}/.changeset/config.json`]: '{}' })), true);
    assert.equal(await detect(CHANGESETS_SOURCE, new MemoryFiles({ [`${PROJECT}/.changeset/a.md`]: '' })), true);
    assert.equal(await detect(CHANGESETS_SOURCE, new MemoryFiles({ [`${PROJECT}/.changeset/README.md`]: '' })), false);
  });

  it('reads every pending changeset as unreleased, its one package as the area and its bump as the kind', async () => {
    const files = new MemoryFiles({
      [`${PROJECT}/.changeset/README.md`]: '# Changesets',
      [`${PROJECT}/.changeset/brave-owls-sing.md`]: fixture('changeset.md'),
      [`${PROJECT}/.changeset/calm-cats-run.md`]: fixture('changeset-crlf-bad-bump.md'),
    });
    const entries = entriesOf(await read(CHANGESETS_SOURCE, files));
    assert.deepEqual(
      entries.map((entry) => [entry.version, entry.area, entry.kind, entry.refs]),
      [
        [undefined, 'general', 'feature', ['.changeset/brave-owls-sing.md']],
        [undefined, '@acme/api', 'behaviour', ['.changeset/calm-cats-run.md']],
      ],
    );
  });

  it('lists only the folder\'s markdown files, sorted, and not its README', () => {
    assert.deepEqual(changesetFilesOf(['README.md', 'b.md', 'config.json', 'a.md']), ['.changeset/a.md', '.changeset/b.md']);
  });
});

describe('RELEASE_PLEASE_SOURCE', () => {
  it('applies when the manifest is there', async () => {
    assert.equal(await detect(RELEASE_PLEASE_SOURCE, new MemoryFiles({ [`${PROJECT}/.release-please-manifest.json`]: '{}' })), true);
    assert.equal(await detect(RELEASE_PLEASE_SOURCE, new MemoryFiles({ [`${PROJECT}/CHANGELOG.md`]: '' })), false);
  });

  it('reads each package changelog, its entries naming the package as area and its folder as the files they touch', async () => {
    const files = new MemoryFiles({
      [`${PROJECT}/.release-please-manifest.json`]: '{"packages/api": "2.1.0"}',
      [`${PROJECT}/packages/api/CHANGELOG.md`]: fixture('release-please.md'),
    });
    const entries = entriesOf(await read(RELEASE_PLEASE_SOURCE, files));
    assert.deepEqual(
      entries.map((entry) => [entry.version, entry.area, entry.kind, entry.files]),
      [
        ['2.1.0', 'packages/api', 'feature', ['packages/api/']],
        ['2.1.0', 'packages/api', 'fix', ['packages/api/']],
        ['2.0.1', 'packages/api', 'fix', ['packages/api/']],
      ],
    );
  });

  it('fails, naming the missing changelog, when the manifest names only packages it cannot find', async () => {
    const result = await read(RELEASE_PLEASE_SOURCE, new MemoryFiles({ [`${PROJECT}/.release-please-manifest.json`]: '{"packages/web": "0.1.0"}' }));
    assert.deepEqual(result, { kind: 'failed', error: 'packages/web/CHANGELOG.md: the manifest names packages/web but its changelog is missing, so it is left out' });
  });
});

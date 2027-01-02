import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertGrowsLinearly } from '../../testing/time-bound.ts';
import { bulletsOf, headingOf, readMarkdownChangelog, releaseHeadingOf } from './markdown.ts';

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('releaseHeadingOf', () => {
  it('reads each release heading form: Keep a Changelog, release-please, a bare version and Unreleased', () => {
    assert.deepEqual(releaseHeadingOf('[1.2.0] - 2024-03-05'), { version: '1.2.0', date: '2024-03-05' });
    assert.deepEqual(releaseHeadingOf('[2.1.0](https://example.com/compare/v2.0.0...v2.1.0) (2024-05-01)'), { version: '2.1.0', date: '2024-05-01' });
    assert.deepEqual(releaseHeadingOf('1.0.0 (2023-12-31)'), { version: '1.0.0', date: '2023-12-31' });
    assert.deepEqual(releaseHeadingOf('v3.0.0-rc.1'), { version: '3.0.0-rc.1', date: undefined });
    assert.deepEqual(releaseHeadingOf('[Unreleased]'), { version: undefined, date: undefined });
  });

  it('leaves build metadata off the version, as it orders no release', () => {
    assert.deepEqual(releaseHeadingOf('1.0.0+build.5 (2024-01-02)'), { version: '1.0.0', date: '2024-01-02' });
  });

  it('names no release for a kind heading or a heading with no version', () => {
    assert.equal(releaseHeadingOf('Added'), undefined);
    assert.equal(releaseHeadingOf('Notes from the team'), undefined);
    assert.equal(releaseHeadingOf('1.2'), undefined);
  });

  it('gives no day for a day that does not exist', () => {
    assert.deepEqual(releaseHeadingOf('[1.1.0] - 2024-02-30'), { version: '1.1.0', date: undefined });
  });
});

describe('bulletsOf', () => {
  it('joins indented lines to their bullet and ends a bullet at a paragraph', () => {
    const bullets = bulletsOf(['### Added', '- one', '  more of one', '  - nested', 'A paragraph.', '  not joined']);
    assert.deepEqual(bullets, [{ kind: 'Added', text: 'one more of one nested', step: undefined, refs: [] }]);
  });

  it('takes the commit links and a closing task id out of the text into the refs, the commit by its whole sha', () => {
    const bullets = bulletsOf(['- keep a push ([#12](https://example.com/issues/12)) ([1a2b3c4](https://example.com/commit/1a2b3c4d5e6f7a8b))', '- close it (T7)']);
    assert.deepEqual(
      bullets.map((bullet) => [bullet.text, bullet.refs]),
      [
        ['keep a push (#12)', ['1a2b3c4d5', '#12']],
        ['close it', ['T7']],
      ],
    );
  });

  it('reads what follows "Do: " under a bullet as its step, up to the bullet\'s end', () => {
    const bullets = bulletsOf(['- Rename the key', '  in the config', '  Do: teamrig setup', '  then restart', '- next']);
    assert.deepEqual(
      bullets.map((bullet) => [bullet.text, bullet.step]),
      [
        ['Rename the key in the config', 'teamrig setup then restart'],
        ['next', undefined],
      ],
    );
  });
});

describe('readMarkdownChangelog', () => {
  it('reads a Keep a Changelog file: each release, its day, each section and the pending Unreleased entries', () => {
    const read = readMarkdownChangelog(fixture('keep-a-changelog.md'), 'CHANGELOG.md', 'keep-a-changelog');
    assert.deepEqual(
      read.changes.map((change) => [change.version, change.date, change.kind, change.text]),
      [
        [undefined, undefined, 'Added', 'A dark theme for the settings page.'],
        ['1.2.0', '2024-03-05', 'Added', 'Export to CSV, with every column the table shows.'],
        ['1.2.0', '2024-03-05', 'Added', 'Keyboard shortcuts.'],
        ['1.2.0', '2024-03-05', 'Fixed', 'The login form keeps the typed e-mail after a wrong password.'],
        ['1.1.0', undefined, 'Changed', "Dates show in the reader's zone."],
      ],
    );
    assert.ok(read.changes.every((change) => change.source === 'keep-a-changelog' && change.origin === 'CHANGELOG.md'));
  });

  it('warns on a heading at the releases level that names no version, and leaves its entries out', () => {
    const read = readMarkdownChangelog(fixture('keep-a-changelog.md'), 'CHANGELOG.md', 'keep-a-changelog');
    assert.deepEqual(read.warnings, ['CHANGELOG.md:23: the heading "Notes from the team" names no version, so its entries are left out']);
    assert.ok(!read.changes.some((change) => change.text.includes('left out')));
  });

  it('reads a release-please changelog: commit links dropped, a patch release one level deeper still its own release', () => {
    const read = readMarkdownChangelog(fixture('release-please.md'), 'packages/api/CHANGELOG.md', 'release-please', ['packages/api']);
    assert.deepEqual(
      read.changes.map((change) => [change.version, change.date, change.kind, change.text]),
      [
        ['2.1.0', '2024-05-01', 'Features', '**api:** paginate the list endpoint'],
        ['2.1.0', '2024-05-01', 'Bug Fixes', 'retry a timed-out upload once'],
        ['2.0.1', '2024-04-02', 'Bug Fixes', 'close the socket on shutdown'],
      ],
    );
    assert.ok(read.changes.every((change) => change.packages.join() === 'packages/api'));
    assert.deepEqual(read.warnings, []);
  });

  it('reads a version that comes twice only once, with a warning', () => {
    const read = readMarkdownChangelog('## [1.0.0]\n- first\n## [1.0.0]\n- again\n', 'CHANGELOG.md', 'keep-a-changelog');
    assert.deepEqual(read.changes.map((change) => change.text), ['first']);
    assert.deepEqual(read.warnings, ['CHANGELOG.md:3: 1.0.0 comes twice; only its first section is read']);
  });

  it('warns when no heading names a release, and reads nothing; an empty file is no warning', () => {
    assert.deepEqual(readMarkdownChangelog('# Notes\n- a thing\n', 'CHANGELOG.md', 'keep-a-changelog'), {
      changes: [],
      warnings: ['CHANGELOG.md: no heading names a release (such as "## [1.2.0] - 2024-01-02"), so nothing is read'],
    });
    assert.deepEqual(readMarkdownChangelog('', 'CHANGELOG.md', 'keep-a-changelog'), { changes: [], warnings: [] });
  });

  it('reads long blank runs and open commit links right, in a time that grows with the file and not its square', () => {
    const blanks = ' '.repeat(1_000);
    const kept = readMarkdownChangelog(`## [1.0.0]\n### a${blanks}x\n- b\n`, 'CHANGELOG.md', 'keep-a-changelog');
    assert.equal(kept.changes[0]?.kind, `a${blanks}x`);
    assert.equal(headingOf(`##${blanks}`)?.text, '');

    const separator = String.fromCodePoint(0x2028);
    const shapes: readonly (readonly [string, (scale: number) => string])[] = [
      ['blanks inside a heading', (scale) => `## [1.0.0]\n### a${' '.repeat(scale)}x\n- b\n`],
      ['blanks before a line separator', (scale) => `## [1.0.0]\n###${' \t'.repeat(scale)}${separator}a\n-${' \t'.repeat(scale)}${separator}b\n`],
      ['open commit links', (scale) => `## [1.0.0]\n- b${'([abcdef0]('.repeat(scale)}\n`],
    ];
    for (const [label, make] of shapes) {
      assertGrowsLinearly(label, make, (text) => void readMarkdownChangelog(text, 'CHANGELOG.md', 'keep-a-changelog'), { base: 5_000 });
    }
  });

  it('drops a heading\'s closing run of # only after a space, as markdown does', () => {
    assert.deepEqual(headingOf('## Added ##  '), { depth: 2, text: 'Added' });
    assert.deepEqual(headingOf('### C#'), { depth: 3, text: 'C#' });
    assert.equal(headingOf('#nospace'), undefined);
  });

  it('reads a file with Windows line ends as one with Unix ones', () => {
    const unix = readMarkdownChangelog(fixture('keep-a-changelog.md'), 'CHANGELOG.md', 'keep-a-changelog');
    const windows = readMarkdownChangelog(fixture('keep-a-changelog.md').replace(/\n/g, '\r\n'), 'CHANGELOG.md', 'keep-a-changelog');
    assert.deepEqual(windows, unix);
  });
});

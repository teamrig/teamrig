import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { apiVersionOf, gateVerdict, majorRose, parseSnapshot, snapshotText, surfaceChanges, verdictLines, type Snapshot } from './plugin-api-gate.ts';
import type { Surface } from './plugin-api-surface.ts';

const BEFORE: Surface = {
  Tracker: { optional: false, text: 'interface' },
  'Tracker.open': { optional: false, text: '(id: string) => Promise<void>' },
  'Tracker.label': { optional: true, text: '((name: string) => void) | undefined' },
  API_VERSION: { optional: false, text: '"2.0.0"' },
};

const SNAPSHOT: Snapshot = { apiVersion: '2.0.0', surface: BEFORE };

const withEntries = (entries: Surface, drop: readonly string[] = []): Surface =>
  Object.fromEntries([...Object.entries(BEFORE).filter(([key]) => !drop.includes(key)), ...Object.entries(entries)]);

describe('plugin API gate', () => {
  describe('surfaceChanges', () => {
    it('names a removed member, as a rename leaves it, as breaking', () => {
      const after = withEntries({ 'Tracker.openIssue': { optional: false, text: '(id: string) => Promise<void>' } }, ['Tracker.open']);

      assert.deepEqual(surfaceChanges(BEFORE, after), [
        { key: 'Tracker.open', kind: 'removed', breaks: true },
        { key: 'Tracker.openIssue', kind: 'added', breaks: true },
      ]);
    });

    it('names a member made required as breaking and one made optional as not', () => {
      const after = withEntries({
        'Tracker.label': { optional: false, text: '(name: string) => void' },
        'Tracker.open': { optional: true, text: '(id: string) => Promise<void>' },
      });

      assert.deepEqual(surfaceChanges(BEFORE, after), [
        { key: 'Tracker.label', kind: 'now-required', breaks: true },
        { key: 'Tracker.open', kind: 'now-optional', breaks: false },
      ]);
    });

    it('keeps an added optional member, a new type and a new type of its own required members', () => {
      const after = withEntries({
        'Tracker.close': { optional: true, text: '((id: string) => void) | undefined' },
        Ladder: { optional: false, text: 'interface' },
        'Ladder.models': { optional: false, text: 'readonly string[]' },
        'Ladder(0)': { optional: false, text: '() => void' },
      });

      assert.deepEqual(
        surfaceChanges(BEFORE, after).map((change) => [change.key, change.breaks]),
        [
          ['Ladder', false],
          ['Ladder(0)', false],
          ['Ladder.models', false],
          ['Tracker.close', false],
        ],
      );
    });

    it('lists a changed type for the reviewer without calling it breaking', () => {
      const after = withEntries({ 'Tracker.open': { optional: false, text: '(id: string | number) => Promise<void>' } });

      assert.deepEqual(surfaceChanges(BEFORE, after), [{ key: 'Tracker.open', kind: 'changed', breaks: false }]);
    });

    it('names a required call signature added to an old type as breaking', () => {
      assert.deepEqual(surfaceChanges(BEFORE, withEntries({ 'Tracker(0)': { optional: false, text: '() => void' } })), [{ key: 'Tracker(0)', kind: 'added', breaks: true }]);
    });
  });

  describe('majorRose', () => {
    it('is true only for a higher major of two plain versions', () => {
      assert.equal(majorRose('2.0.0', '3.0.0'), true);
      assert.equal(majorRose('2.0.0', '10.0.0'), true);
      assert.equal(majorRose('2.0.0', '2.9.0'), false);
      assert.equal(majorRose('3.0.0', '2.0.0'), false);
      assert.equal(majorRose('2.0.0', 'next'), false);
      assert.equal(majorRose('v2', '3.0.0'), false);
    });
  });

  describe('gateVerdict', () => {
    it('is same when neither the surface nor the version moved', () => {
      assert.deepEqual(gateVerdict(SNAPSHOT, BEFORE, '2.0.0'), { kind: 'same' });
    });

    it('is short when a change breaks an adapter and the major stayed', () => {
      const verdict = gateVerdict(SNAPSHOT, withEntries({}, ['Tracker.open']), '2.1.0');

      assert.deepEqual(verdict, { kind: 'short', changes: [{ key: 'Tracker.open', kind: 'removed', breaks: true }] });
    });

    it('is unrecorded when a breaking change came with a major rise', () => {
      assert.equal(gateVerdict(SNAPSHOT, withEntries({}, ['Tracker.open']), '3.0.0').kind, 'unrecorded');
    });

    it('is unrecorded for an added optional member with no version move, the snapshot alone behind', () => {
      const verdict = gateVerdict(SNAPSHOT, withEntries({ 'Tracker.close': { optional: true, text: 'string | undefined' } }), '2.0.0');

      assert.deepEqual(verdict, { kind: 'unrecorded', changes: [{ key: 'Tracker.close', kind: 'added', breaks: false }] });
    });

    it('is unrecorded when only the version moved', () => {
      assert.deepEqual(gateVerdict(SNAPSHOT, BEFORE, '3.0.0'), { kind: 'unrecorded', changes: [] });
    });
  });

  describe('verdictLines', () => {
    it('prints nothing for same', () => {
      assert.deepEqual(verdictLines({ kind: 'same' }, SNAPSHOT, '2.0.0'), []);
    });

    it('tells a short change to raise the major, naming each change', () => {
      const lines = verdictLines(gateVerdict(SNAPSHOT, withEntries({}, ['Tracker.open']), '2.0.0'), SNAPSHOT, '2.0.0');

      assert.match(lines[0] ?? '', /^plugin API: 1 change\(s\) .* break an adapter, .* kept its major at 2\.0\.0 from 2\.0\.0:$/u);
      assert.equal(lines[1], '  breaks removed Tracker.open');
      assert.match(lines.at(-1) ?? '', /raise its major .* --write$/u);
    });

    it('tells a behind snapshot to record it, and counts the changes past the twentieth', () => {
      const added: Surface = Object.fromEntries(Array.from({ length: 22 }, (_, index) => [`Tracker.extra${String(index).padStart(2, '0')}`, { optional: true, text: 'string | undefined' }]));
      const lines = verdictLines(gateVerdict(SNAPSHOT, withEntries(added), '2.0.0'), SNAPSHOT, '2.0.0');

      assert.match(lines[0] ?? '', /^plugin API: the snapshot \(tools\/ci\/plugin-api-surface\.json, 2\.0\.0\) is behind the surface at 2\.0\.0, 22 change\(s\):$/u);
      assert.equal(lines[1], '  keeps added Tracker.extra00');
      assert.equal(lines[21], '  and 2 more');
      assert.equal(lines.at(-1), 'record it: node tools/ci/plugin-api-surface-cli.ts --write');
    });

    it('lists the changes that break an adapter first, so the count cut never hides one', () => {
      const added: Surface = Object.fromEntries(Array.from({ length: 22 }, (_, index) => [`Tracker.extra${String(index).padStart(2, '0')}`, { optional: true, text: 'string | undefined' }]));
      const lines = verdictLines(gateVerdict(SNAPSHOT, withEntries(added, ['Tracker.open']), '2.0.0'), SNAPSHOT, '2.0.0');

      assert.equal(lines[1], '  breaks removed Tracker.open');
      assert.equal(lines[2], '  keeps added Tracker.extra00');
      assert.equal(lines[21], '  and 3 more');
    });

    it('says a version-only move with no change count', () => {
      assert.match(verdictLines(gateVerdict(SNAPSHOT, BEFORE, '3.0.0'), SNAPSHOT, '3.0.0')[0] ?? '', /is behind the surface at 3\.0\.0:$/u);
    });
  });

  describe('apiVersionOf', () => {
    it('reads the version from the API_VERSION literal the surface prints', () => {
      assert.equal(apiVersionOf(BEFORE), '2.0.0');
    });

    it('refuses a surface with no API_VERSION, a widened one, or one that is no version', () => {
      assert.throws(() => apiVersionOf({}), /exports no API_VERSION literal like "2\.0\.0" \(it prints nothing\)$/u);
      assert.throws(() => apiVersionOf({ API_VERSION: { optional: false, text: 'string' } }), /\(it prints string\)$/u);
      assert.throws(() => apiVersionOf({ API_VERSION: { optional: false, text: '"two"' } }), /\(it prints "two"\)$/u);
    });
  });

  describe('snapshot file', () => {
    it('round-trips through its text, keys sorted and a $comment saying why it exists', () => {
      const text = snapshotText(SNAPSHOT);
      assert.deepEqual(parseSnapshot(JSON.parse(text)), SNAPSHOT);
      assert.match(text, /^\{\n {2}"\$comment": "The plugin API surface as it shipped \(T6419\)/u);
      assert.ok(text.indexOf('"API_VERSION"') < text.indexOf('"Tracker"'), 'keys are sorted');
    });

    it('refuses a file with no version, no surface, or an entry missing a field', () => {
      assert.throws(() => parseSnapshot([]), /needs an "apiVersion" like "2\.0\.0" and a "surface" object/u);
      assert.throws(() => parseSnapshot({ apiVersion: 'next', surface: {} }), /needs an "apiVersion"/u);
      assert.throws(() => parseSnapshot({ apiVersion: '2.0.0', surface: { A: { text: 'x' } } }), /the snapshot entry A needs a text string and an optional boolean/u);
      assert.throws(() => parseSnapshot({ apiVersion: '2.0.0', surface: { A: 'x' } }), /the snapshot entry A needs/u);
    });
  });
});

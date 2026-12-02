import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testHostIssue } from '../testing/host-issue.ts';
import { areaLabelsOf, formatAreaLabels, mergeAreaLabels, parseAreaLabels, unmappedAreaLabels, type AreaLabels } from './area-labels.ts';

describe('area labels (T5797)', () => {
  it('takes the area labels of open issues only, in lowercase, each with its lowest-numbered issue', () => {
    const labels = areaLabelsOf([
      testHostIssue(7, { labels: ['Area:Hooks', 'bug'] }),
      testHostIssue(3, { labels: ['area:hooks', 'area:hooks'] }),
      testHostIssue(2, { labels: ['area:docs'], state: 'closed' }),
      testHostIssue(9, { labels: ['areas:x', 'docs'] }),
    ]);
    assert.deepEqual([...labels], [['area:hooks', 'gh:acme/web#3']]);
  });

  it('replaces a repository read whole, adds to one whose read was cut, and keeps one it did not read', () => {
    const before: AreaLabels = new Map([
      ['acme/web', new Map([['area:old', 'gh:acme/web#1']])],
      ['acme/cut', new Map([['area:kept', 'gh:acme/cut#1']])],
      ['acme/api', new Map([['area:api', 'gh:acme/api#4']])],
    ]);
    const merged = mergeAreaLabels(before, new Map([
      ['acme/web', { labels: new Map(), cut: false }],
      ['acme/cut', { labels: new Map([['area:new', 'gh:acme/cut#2']]), cut: true }],
    ]));
    assert.deepEqual([...merged.keys()].sort(), ['acme/api', 'acme/cut', 'acme/web']);
    assert.equal(merged.get('acme/web')?.size, 0);
    assert.deepEqual([...(merged.get('acme/cut') ?? [])].sort(), [['area:kept', 'gh:acme/cut#1'], ['area:new', 'gh:acme/cut#2']]);
    assert.deepEqual([...(merged.get('acme/api') ?? [])], [['area:api', 'gh:acme/api#4']]);
  });

  it('lists each label the map lacks once, sorted, across repositories', () => {
    const labels: AreaLabels = new Map([
      ['acme/web', new Map([['area:ui', 'gh:acme/web#2'], ['area:hooks', 'gh:acme/web#5']])],
      ['acme/api', new Map([['area:ui', 'gh:acme/api#1'], ['area:db', 'gh:acme/api#8']])],
    ]);
    assert.deepEqual(unmappedAreaLabels(labels, new Map([['area:hooks', 'alpha']])), [
      { label: 'area:db', ref: 'gh:acme/api#8' },
      { label: 'area:ui', ref: 'gh:acme/api#1' },
    ]);
    assert.deepEqual(unmappedAreaLabels(labels, new Map([['area:hooks', 'alpha'], ['area:ui', 'bravo'], ['area:db', 'bravo']])), []);
  });

  it('reads back what it writes, and reads a broken or other-format file as none', () => {
    const labels: AreaLabels = new Map([['acme/web', new Map([['area:ui', 'gh:acme/web#2']])]]);
    assert.deepEqual(parseAreaLabels(formatAreaLabels(labels)), labels);
    assert.equal(parseAreaLabels('{').size, 0);
    assert.equal(parseAreaLabels(JSON.stringify({ format: 2, repos: {} })).size, 0);
    assert.deepEqual([...(parseAreaLabels(JSON.stringify({ format: 1, repos: { 'acme/web': { 'area:ui': 3, 'area:db': 'gh:acme/web#1' } } })).get('acme/web') ?? [])], [['area:db', 'gh:acme/web#1']]);
  });
});

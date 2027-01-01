import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Flag, FlagKind } from './flags.ts';
import { holdsBack } from './hold-levels.ts';

function flagsOf(...kinds: readonly FlagKind[]): readonly Flag[] {
  return kinds.map((kind) => ({ kind, says: 'says what it found', names: [] }));
}

describe('holdsBack', () => {
  it('holds a text that hides something or offers code to run', () => {
    for (const kind of ['unseen', 'repository', 'package', 'piped-download'] as const) {
      assert.equal(holdsBack(flagsOf(kind)), true, kind);
    }
  });

  it('shows a text whose findings honest texts hold too, however many', () => {
    assert.equal(holdsBack(flagsOf('link', 'assistant', 'urgency', 'license', 'collapsed', 'image-text')), false);
    assert.equal(holdsBack([]), false);
  });

  it('holds a text for one such finding among others', () => {
    assert.equal(holdsBack(flagsOf('link', 'urgency', 'package')), true);
  });
});

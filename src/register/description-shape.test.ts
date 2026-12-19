import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { descriptionShape, descriptionShapeNote } from './description-shape.ts';

describe('descriptionShape (T7379)', () => {
  it('reads each labelled section, in show order, whatever order it was written in', () => {
    const shape = descriptionShape('Why: users cannot read tasks. What: Print tasks in sections. Done when: show prints them. Details: the app calls it.');
    assert.deepEqual(shape.sections, [
      { name: 'What', text: 'Print tasks in sections.' },
      { name: 'Why', text: 'users cannot read tasks.' },
      { name: 'Done when', text: 'show prints them.' },
      { name: 'Details', text: 'the app calls it.' },
    ]);
    assert.deepEqual(shape.missing, []);
  });

  it('reads labels on their own lines, in any case, and Proof as Done when', () => {
    const shape = descriptionShape('what: Fix the sync.\nWHY: it drops lines\nProof: the next sync adds none');
    assert.deepEqual(shape.sections, [
      { name: 'What', text: 'Fix the sync.' },
      { name: 'Why', text: 'it drops lines' },
      { name: 'Done when', text: 'the next sync adds none' },
    ]);
  });

  it('takes the text before the first label as the What, or as Details when a What is labelled', () => {
    assert.deepEqual(descriptionShape('Fix the sync. Why: it drops lines. Done when: none dropped.').sections[0], { name: 'What', text: 'Fix the sync.' });
    assert.deepEqual(descriptionShape('Asked in the meeting. What: Fix it. Why: lost. Done when: kept. Details: more.').sections.at(-1), { name: 'Details', text: 'Asked in the meeting.\nmore.' });
  });

  it('leaves a colon inside a sentence as text', () => {
    const shape = descriptionShape('What: Ask the user why: they know. Why: needed. Done when: asked.');
    assert.deepEqual(shape.sections[0], { name: 'What', text: 'Ask the user why: they know.' });
  });

  it('names the needed sections a description lacks; Details is never needed', () => {
    assert.deepEqual(descriptionShape('What: Fix it. Details: soon.').missing, ['Why', 'Done when']);
    assert.deepEqual(descriptionShape('What: Fix it. Why: x. Done when: y.').missing, []);
  });

  it('reads an old description with no label as its What alone, with no sections to print', () => {
    const shape = descriptionShape('Users wait on it.\nShip it with docs.');
    assert.deepEqual([shape.sections, shape.missing], [[], ['Why', 'Done when']]);
  });

  it('drops an empty section, so it counts as missing', () => {
    assert.deepEqual(descriptionShape('What: Fix it.\nWhy:\nDone when: y.').missing, ['Why']);
  });
});

describe('descriptionShapeNote (T7379)', () => {
  it('names the task, what it lacks and the whole shape', () => {
    assert.equal(
      descriptionShapeNote('T4', 'Fix it.'),
      "T4's description lacks Why, Done when: write it as What: <one plain sentence> Why: <what it is for> Done when: <the proof> Details: <the rest, ids and keys each with a few words saying what they are> (teamrig update <id> --description \"..\")",
    );
  });

  it('says "the description" on a dry run, and nothing for a whole one', () => {
    assert.match(descriptionShapeNote('', 'What: Fix it.') ?? '', /^the description lacks Why, Done when: /u);
    assert.equal(descriptionShapeNote('T4', 'What: Fix it. Why: x. Done when: y.'), undefined);
  });
});

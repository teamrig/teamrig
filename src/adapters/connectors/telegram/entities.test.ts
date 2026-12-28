import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { entitiesOf } from './entities.ts';

const URL_TEXT = 'https://example.com/x';

describe('entitiesOf', () => {
  it('gives bold, code and link their entities in text order, and a list item none', () => {
    assert.deepEqual(
      entitiesOf([
        { kind: 'link', start: 9, end: 12, target: URL_TEXT },
        { kind: 'list', start: 0, end: 12 },
        { kind: 'code', start: 5, end: 8 },
        { kind: 'bold', start: 0, end: 4 },
      ]),
      [
        { type: 'bold', offset: 0, length: 4 },
        { type: 'code', offset: 5, length: 3 },
        { type: 'text_link', offset: 9, length: 3, url: URL_TEXT },
      ],
    );
  });

  it('counts an offset after an emoji in UTF-16 code units, as the app does', () => {
    const text = '😀 bold';
    assert.deepEqual(entitiesOf([{ kind: 'bold', start: text.indexOf('bold'), end: text.length }]), [{ type: 'bold', offset: 3, length: 4 }]);
  });

  it('keeps a link nested in bold', () => {
    assert.deepEqual(entitiesOf([{ kind: 'link', start: 2, end: 4, target: URL_TEXT }, { kind: 'bold', start: 0, end: 6 }]).map(({ type }) => type), ['bold', 'text_link']);
  });

  it('leaves out what the app would refuse: bold on code, and two that overlap in part', () => {
    assert.deepEqual(entitiesOf([{ kind: 'bold', start: 0, end: 6 }, { kind: 'code', start: 2, end: 4 }]).map(({ type }) => type), ['code']);
    assert.deepEqual(entitiesOf([{ kind: 'bold', start: 0, end: 4 }, { kind: 'link', start: 2, end: 6, target: URL_TEXT }]).map(({ type }) => type), ['text_link']);
  });

  it('leaves out an empty mark and a link with no target', () => {
    assert.deepEqual(entitiesOf([{ kind: 'bold', start: 3, end: 3 }, { kind: 'link', start: 0, end: 2 }]), []);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { AREA_TAG, CASE_ID, CASE_KINDS, CASE_RECORD_FORMAT, CASE_STATUSES, CONTEXT_FIELD_KEYS, FIELD_MAX, HEADER_FIELD_KEYS, REQUIRED_HEADER_KEYS, TITLE_MAX } from './record.ts';
import { TASK_ID } from '../register/model.ts';

const raw: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/case-record.schema.json', import.meta.url), 'utf8'));

function objectAt(value: unknown, ...path: string[]): JsonRecord {
  let at = value;
  for (const key of path) {
    assert.ok(isRecord(at), `no object at ${path.join('.')}`);
    at = at[key];
  }
  assert.ok(isRecord(at), `no object at ${path.join('.')}`);
  return at;
}

const schema = objectAt(raw);
const properties = objectAt(schema, 'properties');

/** A pattern the schema holds is the parser's own regex, so the two cannot drift. */
function patternOf(...path: string[]): unknown {
  return objectAt(properties, ...path)['pattern'];
}

describe('case-record.schema.json', () => {
  it('names every header field the parser reads and refuses others, the same required ones', () => {
    assert.equal(schema['additionalProperties'], false);
    assert.deepEqual(Object.keys(properties).sort(), [...HEADER_FIELD_KEYS].sort());
    assert.deepEqual(schema['required'], REQUIRED_HEADER_KEYS);
    const context = objectAt(properties, 'context');
    assert.equal(context['additionalProperties'], false);
    assert.deepEqual(Object.keys(objectAt(context, 'properties')).sort(), [...CONTEXT_FIELD_KEYS].sort());
    assert.deepEqual(context['required'], CONTEXT_FIELD_KEYS);
  });

  it('holds the parser format, enums, patterns and bounds', () => {
    assert.equal(objectAt(properties, 'v')['const'], CASE_RECORD_FORMAT);
    assert.deepEqual(objectAt(properties, 'kind')['enum'], CASE_KINDS);
    assert.deepEqual(objectAt(properties, 'status')['enum'], CASE_STATUSES);
    assert.equal(patternOf('id'), CASE_ID.source);
    assert.equal(patternOf('supersedes', 'items'), CASE_ID.source);
    assert.equal(patternOf('tasks', 'items'), TASK_ID.source);
    assert.equal(patternOf('areas', 'items'), AREA_TAG.source);
    assert.equal(objectAt(properties, 'title')['maxLength'], TITLE_MAX);
    for (const path of [['links', 'items'], ['decidedBy'], ['context', 'properties', 'model'], ['context', 'properties', 'cli']]) {
      assert.equal(objectAt(properties, ...path)['maxLength'], FIELD_MAX, path.join('.'));
    }
  });

  it('requires the change object on a change record and refuses it on any other', () => {
    assert.deepEqual(schema['if'], { properties: { kind: { const: 'change' } } });
    assert.deepEqual(schema['then'], { required: ['change'] });
    assert.deepEqual(schema['else'], { not: { required: ['change'] } });
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import {
  ACT_ARGS_KEYS,
  ACT_COMMAND,
  ACT_FLAG,
  ACT_ID,
  ACT_INSTANT,
  ACT_ITEMS_MAX,
  ACT_KEYS,
  ACT_OUTCOMES,
  ACT_POSITIONAL,
  ACT_REFUSALS,
  ACT_REVISION,
  ACT_TEXT_MAX,
  ACT_VALUE,
  actAnswer,
  ACTED_ON_IDS,
  ACTED_ON_KEYS,
  ACTOR_FLAGS,
} from './act.ts';
import { CONNECTION_STATES, stateMessage } from './connection-state.ts';
import { answerOf, DOCUMENTS, unchangedAnswer } from './envelope.ts';
import { EVENTS, helloFrame } from './events.ts';
import { featuresAnswer } from './features.ts';
import { VERSION_TEXT } from './version.ts';

const raw: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/interface-messages.schema.json', import.meta.url), 'utf8'));

function objectAt(value: unknown, ...path: string[]): JsonRecord {
  let at = value;
  for (const key of path) {
    assert.ok(isRecord(at), `no object at ${path.join('.')}`);
    at = at[key];
  }
  assert.ok(isRecord(at), `no object at ${path.join('.')}`);
  return at;
}

function listAt(record: JsonRecord, key: string): readonly unknown[] {
  const value = record[key];
  assert.ok(Array.isArray(value), `no list at ${key}`);
  return value;
}

const defs = objectAt(raw, '$defs');
const act = objectAt(defs, 'act');
const args = objectAt(act, 'properties', 'args');
const thing = objectAt(act, 'properties', 'on', 'items');

/** A closed object of the schema names exactly the parser's keys, all of them required. */
function assertClosed(schema: JsonRecord, keys: readonly string[]): void {
  assert.equal(schema['additionalProperties'], false);
  assert.deepEqual(Object.keys(objectAt(schema, 'properties')), keys);
  assert.deepEqual(schema['required'], keys);
}

describe('interface-messages.schema.json', () => {
  it('holds the five messages and the answer to an act', () => {
    const refs = listAt(objectAt(raw), 'anyOf').map((entry) => objectAt(entry)['$ref']);
    assert.deepEqual(refs, ['read', 'changed', 'act', 'actAnswer', 'features', 'state'].map((name) => `#/$defs/${name}`));
  });

  it('closes an act on the fields its reader takes, with no actor', () => {
    assertClosed(act, ACT_KEYS);
    assertClosed(args, ACT_ARGS_KEYS);
    assertClosed(thing, ACTED_ON_KEYS);
    const names = [objectAt(args, 'properties', 'flags', 'propertyNames'), objectAt(args, 'properties', 'switches', 'items')];
    for (const name of names) {
      assert.equal(name['pattern'], ACT_FLAG.source);
      assert.deepEqual(objectAt(name, 'not')['enum'], ACTOR_FLAGS);
    }
  });

  it("holds the act reader's patterns and bounds", () => {
    assert.equal(objectAt(act, 'properties', 'id')['pattern'], ACT_ID.source);
    assert.equal(objectAt(act, 'properties', 'at')['pattern'], ACT_INSTANT.source);
    assert.equal(objectAt(act, 'properties', 'command')['pattern'], ACT_COMMAND.source);
    assert.equal(objectAt(defs, 'features', 'properties', 'acts', 'items')['pattern'], ACT_COMMAND.source);
    assert.equal(objectAt(thing, 'properties', 'revision')['pattern'], ACT_REVISION.source);
    assert.equal(objectAt(act, 'properties', 'on')['maxItems'], ACT_ITEMS_MAX);
    assert.equal(objectAt(args, 'properties', 'positionals')['maxItems'], ACT_ITEMS_MAX);
    assert.equal(objectAt(args, 'properties', 'switches')['maxItems'], ACT_ITEMS_MAX);
    assert.equal(objectAt(args, 'properties', 'flags')['maxProperties'], ACT_ITEMS_MAX);
    const texts = [objectAt(args, 'properties', 'positionals', 'items'), objectAt(args, 'properties', 'flags', 'additionalProperties')];
    assert.deepEqual(texts.map((text) => text['pattern']), [ACT_POSITIONAL.source, ACT_VALUE.source]);
    assert.deepEqual(texts.map((text) => text['maxLength']), [ACT_TEXT_MAX, ACT_TEXT_MAX]);
    const ids = listAt(objectAt(defs, 'thingId'), 'oneOf').map((entry) => [objectAt(entry, 'properties', 'kind')['const'], objectAt(entry, 'properties', 'id')['pattern']]);
    assert.deepEqual(ids, Object.entries(ACTED_ON_IDS).map(([kind, pattern]) => [kind, pattern.source]));
    assert.deepEqual(objectAt(defs, 'thingId', 'properties', 'kind')['enum'], Object.keys(ACTED_ON_IDS));
  });

  it('names the documents, events, outcomes, refusals and states the code does', () => {
    assert.equal(objectAt(defs, 'version')['pattern'], VERSION_TEXT.source);
    assert.deepEqual(objectAt(defs, 'document')['enum'], DOCUMENTS);
    assert.deepEqual(objectAt(defs, 'changed', 'properties', 'event')['enum'], EVENTS);
    assert.deepEqual(objectAt(defs, 'actAnswer', 'properties', 'outcome')['enum'], ACT_OUTCOMES);
    const branches = listAt(objectAt(defs, 'actAnswer'), 'oneOf').map((entry) => objectAt(entry, 'properties'));
    assert.deepEqual(branches.map((branch) => objectAt(branch, 'outcome')['const']), ACT_OUTCOMES);
    const refused = branches.find((branch) => objectAt(branch, 'outcome')['const'] === 'refused');
    assert.deepEqual(objectAt(refused, 'refusal')['enum'], ACT_REFUSALS);
    assert.deepEqual(objectAt(defs, 'state', 'properties', 'state')['enum'], CONNECTION_STATES);
  });

  it('requires of each answer only what its builder writes', () => {
    const built: readonly (readonly [string, object])[] = [
      ['read', answerOf('tasks', 'r1', [], {})],
      ['read', unchangedAnswer('tasks', 'r1')],
      ['changed', helloFrame([])],
      ['actAnswer', actAnswer(null, { outcome: 'moved', moved: [] })],
      ['features', featuresAnswer([])],
      ['state', stateMessage('live', '2027-01-01T14:05:00.000Z', null)],
    ];
    for (const [name, message] of built) {
      const missing = listAt(objectAt(defs, name), 'required').filter((key) => typeof key !== 'string' || !Object.hasOwn(message, key));
      assert.deepEqual(missing, [], name);
    }
  });
});

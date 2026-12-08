import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { unknownConfigKeys } from './unknown-keys.ts';

const SCHEMA: JsonRecord = {
  type: 'object',
  properties: {
    sessions: { type: 'array', items: { type: 'string' } },
    roles: { type: 'object', properties: { lead: { type: 'string' } }, additionalProperties: false },
    repos: { type: 'object', additionalProperties: { $ref: '#/$defs/repo' } },
    labels: { type: 'object', additionalProperties: true },
    hooks: { type: 'array', items: { type: 'object', properties: { run: { type: 'string' } } } },
    either: { oneOf: [{ type: 'string' }, { type: 'object', properties: { a: { type: 'string' } } }] },
  },
  $defs: { repo: { type: 'object', properties: { dir: { type: 'string' } } } },
};

async function realSchema(): Promise<JsonRecord> {
  const raw: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8'));
  assert.ok(isRecord(raw), 'the schema must be a JSON object');
  return raw;
}

describe('unknownConfigKeys', () => {
  it('passes every key the schema describes, through a $ref, a map and a list', () => {
    const raw = { sessions: ['a'], roles: { lead: 'a' }, repos: { web: { dir: '/w' } }, labels: { any: 1 }, hooks: [{ run: 'x' }], either: { b: 1 } };
    assert.deepEqual(unknownConfigKeys(SCHEMA, raw), []);
  });

  it('names each key the schema lacks by its full path, at the top, in a map entry and in a list item', () => {
    const raw = { sessions: ['a'], roles: { lead: 'a', boss: 'b' }, repos: { web: { dir: '/w', run: 'x' } }, hooks: [{ run: 'x' }, { shell: 'y' }], extra: true };
    assert.deepEqual(unknownConfigKeys(SCHEMA, raw), ['roles.boss', 'repos.web.run', 'hooks[1].shell', 'extra']);
  });

  it('passes a comment key starting with _ at any depth, where a closed object or a list item would refuse it (T6781)', () => {
    const raw = { _note: 'why', roles: { lead: 'a', _note: 'x' }, repos: { web: { dir: '/w', _why: 'y' } }, hooks: [{ run: 'x', _note: 'z' }] };
    assert.deepEqual(unknownConfigKeys(SCHEMA, raw), []);
    assert.deepEqual(unknownConfigKeys(SCHEMA, { roles: { lead: 'a', note: 'x' } }), ['roles.note']);
  });

  it('checks a map entry named with _ like any other entry, as the loader reads it as one', () => {
    assert.deepEqual(unknownConfigKeys(SCHEMA, { repos: { _web: { dir: '/w', run: 'x' } } }), ['repos._web.run']);
  });

  it('passes the _note keys a real config keeps under prompts, delivery.queue and refresh (T6781)', async () => {
    const schema = await realSchema();
    const raw = { sessions: ['ann'], roles: { lead: 'ann' }, prompts: { _note: 'a' }, delivery: { queue: { _note: 'b' } }, refresh: { _note: 'c' } };
    assert.deepEqual(unknownConfigKeys(schema, raw), []);
  });

  it('finds nothing unknown in a config of the shipped schema, and names a key it lacks', async () => {
    const schema = await realSchema();
    assert.deepEqual(unknownConfigKeys(schema, { sessions: ['ann'], roles: { lead: 'ann' }, delivery: { repos: {} } }), []);
    assert.deepEqual(unknownConfigKeys(schema, { sessions: ['ann'], roles: { lead: 'ann' }, notAKey: 1 }), ['notAKey']);
  });
});

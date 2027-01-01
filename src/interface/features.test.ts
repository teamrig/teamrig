import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DOCUMENTS } from './envelope.ts';
import { EVENTS } from './events.ts';
import { featuresAnswer } from './features.ts';
import { checkInterfaceRange, INTERFACE_VERSION, parseInterfaceVersion } from './version.ts';

describe('the features message', () => {
  it('names every document and event this core serves, and the acts it was given', () => {
    const answer = featuresAnswer(['set', 'inbox add']);
    assert.equal(answer.interface, INTERFACE_VERSION);
    assert.equal(answer.message, 'features');
    assert.deepEqual(answer.documents, DOCUMENTS);
    assert.deepEqual(answer.events, EVENTS);
    assert.deepEqual(answer.acts, ['set', 'inbox add']);
  });

  it('names a range whose both ends the version check serves, the newest being the served version', () => {
    const { oldest, newest } = featuresAnswer([]).speaks;
    assert.equal(newest, INTERFACE_VERSION);
    for (const end of [oldest, newest]) {
      const version = parseInterfaceVersion(end);
      assert.ok(version !== undefined, `${end} is a version`);
      assert.deepEqual(checkInterfaceRange(version), { served: true }, end);
    }
  });
});

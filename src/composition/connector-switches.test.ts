import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isConnectorDeclaration } from '../plugin-api/index.ts';
import { CONNECTOR_ADAPTERS } from './adapters.ts';
import { OLDER_OFF_SWITCHES, SHIPPED_CONNECTOR_DECLARATIONS, olderOffSwitchesOf } from './connector-switches.ts';

describe('the off switches of the shipped connectors (T7104)', () => {
  it('reads the declaration of every connector teamrig ships, each sound, and no other', () => {
    assert.deepEqual(SHIPPED_CONNECTOR_DECLARATIONS.map((declaration) => declaration.id).sort(), Object.keys(CONNECTOR_ADAPTERS).sort());
    for (const declaration of SHIPPED_CONNECTOR_DECLARATIONS) assert.equal(isConnectorDeclaration(declaration), true, declaration.id);
  });

  it("names GitHub's first switch as its older one, and none for a connector that declares none or no shipped one", () => {
    assert.deepEqual(olderOffSwitchesOf('github'), ['TEAMRIG_GITHUB']);
    assert.deepEqual(olderOffSwitchesOf('jira'), []);
    assert.deepEqual(olderOffSwitchesOf('no-such-connector'), []);
  });

  it('lists every older switch a shipped connector declares, the machine settings a queued step takes from its dispatcher', () => {
    assert.deepEqual(OLDER_OFF_SWITCHES, ['TEAMRIG_GITHUB']);
  });
});

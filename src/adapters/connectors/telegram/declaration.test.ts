import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { API_VERSION, apiVersionNotice, connectorDeclarationProblems, featuresOf } from '../../../plugin-api/index.ts';
import { API_HOST, declaration } from './declaration.ts';

describe('the Telegram declaration (T5809)', () => {
  it('declares a chat connector built for the plugin API of this teamrig', () => {
    assert.deepEqual(connectorDeclarationProblems(declaration), []);
    assert.equal(declaration.id, 'telegram');
    assert.equal(declaration.name, 'Telegram');
    assert.deepEqual(declaration.kinds, ['chat']);
    assert.equal(declaration.refPrefix, 'telegram:');
    assert.equal(apiVersionNotice(declaration.apiVersion, API_VERSION), undefined);
  });

  it('may reach the Bot API and no other host', () => {
    assert.equal(API_HOST, 'api.telegram.org');
    assert.deepEqual(declaration.chatHosts, [API_HOST]);
  });

  it('sends and splits, checks its token at start, and reads no replies yet', () => {
    const chat = featuresOf('connector').filter((row) => row.group === 'chat');
    assert.deepEqual(Object.fromEntries(chat.map((row) => [row.id, declaration.manifest[row.id].kind])), {
      'chat.send': 'supported',
      'chat.split': 'supported',
      'chat.start': 'partial',
      'chat.poll': 'unsupported',
    });
  });

  it('claims no proof: none was made on a live bot yet', () => {
    for (const row of featuresOf('connector')) {
      const support = declaration.manifest[row.id];
      assert.deepEqual(support.kind === 'unsupported' ? [] : support.proofs, [], row.id);
    }
  });

  it('is no tracker and no code host, and says what such a feature needs', () => {
    const notices = {
      tracker: 'Telegram is a chat app: issues need a tracker connector',
      codehost: 'Telegram is a chat app: pull requests, their checks and their reviews need a code host connector',
    };
    for (const row of featuresOf('connector')) {
      if (row.group === 'tracker' || row.group === 'codehost') {
        assert.deepEqual(declaration.manifest[row.id], { kind: 'unsupported', notice: notices[row.group] }, row.id);
      }
    }
  });
});

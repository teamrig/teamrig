import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_GATED_KEYS } from '../config/owner-gated.ts';
import { chatConnectorIds } from '../composition/team-connectors.ts';
import { isConnectorDeclaration } from '../plugin-api/index.ts';
import { chatDeclarationData, connectorDeclarationData } from '../testing/manifests.ts';
import { chatConfigWarnings } from './chat-check.ts';

/** #2473 slice 1: `check` flags a kind that reaches no chat connector, an id that is none, and an ungated chat config. */
describe('chatConfigWarnings (#2473)', () => {
  it('flags a kind naming no chat connector, and an id not configured or of another kind', () => {
    const notices = { blocker: ['phone'], page: ['gone'], decision: ['github', 'phone'] };
    const warnings = chatConfigWarnings('web', { notices }, { phone: {}, github: {} }, ['phone']);
    assert.deepEqual(warnings.map((warning) => warning.key), ['chat-unknown web decision github', 'chat-unknown web page gone', 'chat-unrouted web page']);
    assert.match(warnings[0]?.text ?? '', /^CHAT-UNKNOWN team web: chat.notices.decision names github, whose adapter is no chat connector/);
    assert.match(warnings[1]?.text ?? '', /that is not configured under connectors/);
    assert.match(warnings[2]?.text ?? '', /^CHAT-UNROUTED team web: chat.notices.page names no configured chat connector/);
  });

  it('is quiet for a map that reaches a chat connector, and for an empty map', () => {
    assert.deepEqual(chatConfigWarnings('web', { notices: { blocker: ['phone'] } }, { phone: {} }, ['phone']), []);
    assert.deepEqual(chatConfigWarnings('web', { notices: {} }, {}, []), []);
  });

  it('flags chat or connectors left out of the owner-gated keys (C1), and holds both gated today', () => {
    assert.deepEqual(chatConfigWarnings('web', { notices: {} }, {}, []), []);
    const ungated = OWNER_GATED_KEYS.filter((path) => path[0] !== 'chat' && path[0] !== 'connectors');
    assert.deepEqual(chatConfigWarnings('web', { notices: {} }, {}, [], ungated).map((warning) => warning.key), ['chat-ungated web chat', 'chat-ungated web connectors']);
  });
});

describe('chatConnectorIds (#2473)', () => {
  it('takes the configured sections whose adapter declares the chat kind', () => {
    const declarations = [chatDeclarationData({ id: 'phone' }), connectorDeclarationData({ id: 'github' }), chatDeclarationData({ id: 'unused' })].flatMap((data) => (isConnectorDeclaration(data) ? [data] : []));
    assert.equal(declarations.length, 3);
    assert.deepEqual(chatConnectorIds(declarations, { connectors: { github: {}, phone: {} } }), ['phone']);
  });
});

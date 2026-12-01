import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PromptSecret } from '../secret-guard/prompt-secrets.ts';
import { promptSecretReason } from './prompt-secret.ts';

const GITHUB: PromptSecret = { id: 'github-token', description: 'GitHub token', hash: 'a'.repeat(64) };
const URL_CREDENTIALS: PromptSecret = { id: 'url-credentials', description: 'credentials in a URL', hash: 'b'.repeat(64) };
const HOST = 'Some CLI';

describe('promptSecretReason', () => {
  it('names each shape once, what to send instead and that the value is leaked', () => {
    const reason = promptSecretReason([GITHUB, { ...GITHUB, hash: 'c'.repeat(64) }, URL_CREDENTIALS], { kind: 'cleaned', lines: 0, pastes: 0 }, HOST);
    assert.equal(
      reason,
      'teamrig stopped this prompt before Some CLI read it: it looks like it holds a secret (GitHub token, credentials in a URL). Send its name or the file it is kept in instead; the value counts as leaked: rotate it.',
    );
  });

  it('names the host it is given and no other, on every outcome (T5812)', () => {
    for (const outcome of [{ kind: 'cleaned', lines: 1, pastes: 0 }, { kind: 'retry' }, { kind: 'failed' }, { kind: 'unknown' }] as const) {
      const reason = promptSecretReason([GITHUB], outcome, 'Antigravity CLI');
      assert.match(reason, /before Antigravity CLI read it/, outcome.kind);
      assert.doesNotMatch(reason, /Claude/, outcome.kind);
    }
  });

  it('says what the clean removed, and whether a failed one is tried again', () => {
    assert.match(promptSecretReason([GITHUB], { kind: 'cleaned', lines: 1, pastes: 2 }, HOST), /rotate it\. Removed from Some CLI's prompt history: 1 line and 2 pasted texts that held it\.$/);
    assert.match(promptSecretReason([GITHUB], { kind: 'cleaned', lines: 3, pastes: 1 }, HOST), /3 lines and 1 pasted text that/);
    assert.match(promptSecretReason([GITHUB], { kind: 'retry' }, HOST), /Some CLI's prompt history failed; your next prompt tries again\.$/);
    assert.match(promptSecretReason([GITHUB], { kind: 'failed' }, HOST), /failed: an earlier prompt that held it may stay in that history\.$/);
    assert.match(promptSecretReason([GITHUB], { kind: 'unknown' }, HOST), /rotate it\. teamrig does not know where this host keeps a prompt history, so it cleaned none\.$/);
  });

  it('never holds a hash', () => {
    assert.doesNotMatch(promptSecretReason([GITHUB], { kind: 'cleaned', lines: 1, pastes: 0 }, HOST), /a{64}/);
  });
});

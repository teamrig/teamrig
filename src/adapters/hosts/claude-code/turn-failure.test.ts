import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hookBridge } from './hook-bridge.ts';
import { toolCallShape } from './tool-call.ts';

const bridge = hookBridge(toolCallShape('linux'));

describe("Claude Code's failed turns", () => {
  it('sorts each error its StopFailure hook names', () => {
    const classes: Readonly<Record<string, string>> = {
      server_error: 'transient',
      overloaded: 'transient',
      rate_limit: 'usage-limit',
      authentication_failed: 'login',
      max_output_tokens: 'too-long',
      oauth_org_not_allowed: 'lasting',
      account_on_hold: 'lasting',
      billing_error: 'lasting',
      invalid_request: 'lasting',
      model_not_found: 'lasting',
      cloud_credential_error: 'lasting',
    };
    for (const [error, failure] of Object.entries(classes)) {
      assert.equal(bridge.turnFailureOf?.(error), failure, error);
    }
  });

  it('leaves no error, `unknown` and a word it does not know unnamed', () => {
    for (const error of [undefined, 'unknown', 'a_later_error', '', 'constructor']) {
      assert.equal(bridge.turnFailureOf?.(error), 'unnamed', String(error));
    }
  });
});

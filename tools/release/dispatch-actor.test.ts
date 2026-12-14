import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dispatchRefusal, WORKFLOW_TOKEN_ACTOR } from './dispatch-actor.ts';

const PERSON = 'a-maintainer';

describe('dispatchRefusal', () => {
  it('never refuses a run that is not a dispatch, or one outside GitHub Actions', () => {
    for (const event of ['schedule', 'push', 'workflow_run', undefined]) {
      assert.equal(dispatchRefusal({ GITHUB_EVENT_NAME: event, GITHUB_ACTOR: WORKFLOW_TOKEN_ACTOR, GITHUB_TRIGGERING_ACTOR: WORKFLOW_TOKEN_ACTOR }), undefined);
    }
  });

  it('lets a person dispatch a run, and another person re-run it', () => {
    assert.equal(dispatchRefusal({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: PERSON, GITHUB_TRIGGERING_ACTOR: PERSON }), undefined);
    assert.equal(dispatchRefusal({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: PERSON, GITHUB_TRIGGERING_ACTOR: 'another-maintainer' }), undefined);
  });

  it("refuses a dispatch by the workflow token, and a person's re-run of one", () => {
    const byBot = dispatchRefusal({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: WORKFLOW_TOKEN_ACTOR, GITHUB_TRIGGERING_ACTOR: WORKFLOW_TOKEN_ACTOR });
    assert.match(byBot ?? '', /github-actions\[bot\] started or re-ran is refused/);
    const rerun = dispatchRefusal({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: WORKFLOW_TOKEN_ACTOR, GITHUB_TRIGGERING_ACTOR: PERSON });
    assert.match(rerun ?? '', /refused/);
    const botRerun = dispatchRefusal({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: PERSON, GITHUB_TRIGGERING_ACTOR: WORKFLOW_TOKEN_ACTOR });
    assert.match(botRerun ?? '', /refused/);
  });

  it('refuses a dispatch that does not say who started it', () => {
    for (const env of [{ GITHUB_ACTOR: PERSON }, { GITHUB_TRIGGERING_ACTOR: PERSON }, { GITHUB_ACTOR: '', GITHUB_TRIGGERING_ACTOR: PERSON }]) {
      assert.match(dispatchRefusal({ GITHUB_EVENT_NAME: 'workflow_dispatch', ...env }) ?? '', /needs GITHUB_ACTOR and GITHUB_TRIGGERING_ACTOR/);
    }
  });
});

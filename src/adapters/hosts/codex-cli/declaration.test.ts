import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { declaration } from './declaration.ts';
import { hostSteps } from './steps.ts';

describe('Codex CLI declaration: rows Codex itself cannot serve', () => {
  it('says the in-tab row is out of reach on Codex and names the refresh it has instead, the steps port reload', () => {
    const row = declaration.manifest['sessions.in-tab'];
    assert.equal(row.kind, 'unsupported');
    assert.match(row.notice, /no in-tab mod/);
    assert.match(hostSteps.reloadPlugins, /\/exit, then codex resume/);
    assert.match(row.notice, /\/exit, then codex resume/);
  });

  it('says a refresh carries nothing over on Codex, and never reads as merely not built yet', () => {
    const row = declaration.manifest['sessions.carry'];
    assert.equal(row.kind, 'unsupported');
    assert.doesNotMatch(row.notice, /not built/);
  });
});

describe('Codex CLI declaration: waking an idle session', () => {
  it('says the wake is built in part and names both starts codex queue cannot reach', () => {
    const row = declaration.manifest['sessions.wake'];
    assert.ok(row.kind === 'partial', `sessions.wake is ${row.kind}, not partial`);
    assert.match(row.missing, /effort other than the person's own Codex config's/);
    assert.match(row.missing, /workspace-write/);
    assert.deepEqual(row.proofs, []);
  });
});

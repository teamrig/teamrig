import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { formatIssue } from '../config/reader.ts';
import { readUserPolicy, userPolicyPath } from './user-policy.ts';

const KIT_HOME = '/kit-home';

async function readText(text: string) {
  const policy = await readUserPolicy(new MemoryFiles({ [userPolicyPath(KIT_HOME)]: text }), KIT_HOME);
  return { rules: policy.rules, issues: policy.issues.map(formatIssue) };
}

describe('readUserPolicy', () => {
  it('lives at policy.json in the kit home', () => {
    assert.equal(userPolicyPath(KIT_HOME).replaceAll('\\', '/'), `${KIT_HOME}/policy.json`);
  });

  it('sets nothing when there is no file', async () => {
    assert.deepEqual(await readUserPolicy(new MemoryFiles(), KIT_HOME), { rules: [], issues: [] });
  });

  it('reads the rules as the team config reads them', async () => {
    const { rules, issues } = await readText(JSON.stringify({ rules: [{ kind: 'lookup', effort: { highest: 'medium' } }, { model: { highest: 'large' } }] }));
    assert.deepEqual(issues, []);
    assert.deepEqual(rules, [{ kind: 'lookup', effort: { highest: 'medium' } }, { model: { highest: 'large' } }]);
  });

  it('refuses an area, which names a session of one team, and any key besides rules', async () => {
    const { issues } = await readText(JSON.stringify({ rules: [{ area: 'api', effort: { usual: 'low' } }], extra: true }));
    assert.deepEqual(issues, ['extra: is no policy file key; it holds only rules', 'rules[0].area: is no key here; it holds only kind, model, effort']);
  });

  it('refuses a file that is not JSON or not an object, naming the file', async () => {
    assert.match((await readText('{')).issues[0] ?? '', /^policy\.json: is not valid JSON/);
    assert.deepEqual((await readText('[]')).issues, ['policy.json: is not a JSON object']);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { MAX_POLICY_RULES } from '../config/parse.ts';
import { formatIssue } from '../config/reader.ts';
import type { PolicyRule } from '../config/types.ts';
import { readUserPolicy, userPolicyPath, writeUserRules } from './user-policy.ts';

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

describe('writeUserRules', () => {
  it('writes the rules as its reader takes them back, over the ones there', async () => {
    const files = new MemoryFiles({ [userPolicyPath(KIT_HOME)]: JSON.stringify({ rules: [{ effort: { usual: 'low' } }] }) });
    const rules: readonly PolicyRule[] = [{ model: { highest: 'large' } }, { kind: 'lookup', effort: { highest: 'medium' } }];
    assert.deepEqual(await writeUserRules(files, KIT_HOME, rules), []);
    assert.deepEqual(await readUserPolicy(files, KIT_HOME), { rules, issues: [] });
  });

  it('writes no rules once the last is cleared, which sets nothing', async () => {
    const files = new MemoryFiles();
    assert.deepEqual(await writeUserRules(files, KIT_HOME, []), []);
    assert.deepEqual(await readUserPolicy(files, KIT_HOME), { rules: [], issues: [] });
  });

  it('writes nothing its reader would refuse, and says what: an area, or too many rules', async () => {
    const before = JSON.stringify({ rules: [{ effort: { usual: 'low' } }] });
    const files = new MemoryFiles({ [userPolicyPath(KIT_HOME)]: before });
    const withArea = await writeUserRules(files, KIT_HOME, [{ area: 'api', effort: { usual: 'low' } }]);
    assert.deepEqual(withArea.map(formatIssue), ['rules[0].area: is no key here; it holds only kind, model, effort']);
    const tooMany = Array.from({ length: MAX_POLICY_RULES + 1 }, (): PolicyRule => ({ effort: { usual: 'low' } }));
    assert.notDeepEqual(await writeUserRules(files, KIT_HOME, tooMany), []);
    assert.equal(await files.read(userPolicyPath(KIT_HOME)), before);
  });
});

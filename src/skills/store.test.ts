import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryFiles } from '../testing/memory-files.ts';
import { SkillDir, SkillFolders } from './store.ts';

const DIR = 'home/skills';

describe('SkillDir', () => {
  const files = new MemoryFiles({
    [`${DIR}/bravo-deploy/SKILL.md`]: 'b',
    [`${DIR}/alpha-review/SKILL.md`]: 'a',
    [`${DIR}/alpha-review/helper.ts`]: 'x',
    [`${DIR}/alpha-review/helper.test.ts`]: 'a spec, not read',
    [`${DIR}/alpha-review/notes.md`]: 'not a script',
    [`${DIR}/alpha-review/node_modules/dep/index.js`]: 'not read',
    [`${DIR}/cache/index.json`]: '{}',
    [`${DIR}/Bad_Name/SKILL.md`]: 'z',
    'home/outside/SKILL.md': 'o',
  });
  const skills = new SkillDir(files, DIR);

  it('reads every folder with a SKILL.md, in name order, with the scripts at its top and not their specs', async () => {
    assert.deepEqual(await skills.readAll(), [
      { name: 'alpha-review', text: 'a', scripts: [{ name: 'helper.ts', text: 'x' }] },
      { name: 'bravo-deploy', text: 'b', scripts: [] },
    ]);
  });

  it('knows which skills exist and never looks outside the folder', async () => {
    assert.equal(await skills.exists('alpha-review'), true);
    assert.equal(await skills.exists('cache'), false);
    assert.equal(await skills.exists('../outside'), false);
    assert.equal(skills.pathOf('alpha-review'), `${DIR}/alpha-review/SKILL.md`);
  });
});

describe('SkillFolders', () => {
  const files = new MemoryFiles({
    'home/skills/team-deploy/SKILL.md': 't',
    'work/app/.claude/skills/dev-design-issue/SKILL.md': 'p',
    'opt/teamrig/skills/write-issue/SKILL.md': 'w',
  });
  const folders = new SkillFolders([new SkillDir(files, 'home/skills'), new SkillDir(files, 'work/app/.claude/skills')], new SkillDir(files, 'opt/teamrig/skills'));

  it("finds a skill of the team's folder, the project's and the plugin's, the plugin's by its bare name or teamrig:<name> (#1290)", async () => {
    for (const name of ['team-deploy', 'dev-design-issue', 'write-issue', 'teamrig:write-issue']) {
      assert.equal(await folders.exists(name), true, name);
    }
  });

  it("refuses a name found nowhere, a teamrig: name of another folder's skill, and any plugin name with no plugin folder", async () => {
    for (const name of ['web-build', 'teamrig:team-deploy', 'other:write-issue', 'teamrig:../skills/team-deploy']) {
      assert.equal(await folders.exists(name), false, name);
    }
    assert.equal(await new SkillFolders([new SkillDir(files, 'home/skills')], undefined).exists('teamrig:write-issue'), false);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { APP, CliHarness, type RunOptions } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const AS_ALPHA: RunOptions = { env: { TEAMRIG_SESSION: 'alpha' } };
/** The quiet host's entry script is `/opt/teamrig/dist/cli/main.js`, so the installed plugin's skills sit here. */
const PLUGIN_SKILLS = '/opt/teamrig/skills';

async function closedWith(kit: CliHarness, skill: string): Promise<{ code: number; out: string }> {
  await kit.run(['add', '--title', 'Write the issue', '--description', 'what and why', '--priority', 'p2'], AS_ALPHA);
  const result = await kit.run(['set', 'T1', '--status', 'done', '--note', 'filed', '--evidence', 'abc1234', '--skill', skill, '--followups', 'none'], AS_ALPHA);
  return { code: result.code, out: [...result.stdout, ...result.stderr].join(' ') };
}

describe('set --skill cites a plugin or project skill (#1290)', () => {
  it("takes a skill of the installed plugin, by its bare name or teamrig:<name>, and one of the project's .claude/skills", async () => {
    for (const [skill, path] of [
      ['write-issue', join(PLUGIN_SKILLS, 'write-issue', 'SKILL.md')],
      ['teamrig:write-issue', join(PLUGIN_SKILLS, 'write-issue', 'SKILL.md')],
      ['dev-design-issue', join(APP, '.claude', 'skills', 'dev-design-issue', 'SKILL.md')],
    ] as const) {
      const kit = new CliHarness();
      await kit.files.write(path, '---\nname: x\n---\n');
      const { code, out } = await closedWith(kit, skill);
      assert.equal(code, EXIT.ok, `${skill}: ${out}`);
    }
  });

  it('still refuses a name found in no folder', async () => {
    const { code, out } = await closedWith(new CliHarness(), 'web-build');
    assert.equal(code, EXIT.refused);
    assert.match(out, /no skill named web-build/);
  });
});

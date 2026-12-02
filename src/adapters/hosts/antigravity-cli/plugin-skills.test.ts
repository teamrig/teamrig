import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { antigravityPluginSkills } from './plugin-skills.ts';

describe('antigravityPluginSkills', () => {
  it("keeps teamrig's skills one level below a plugin folder of its own, never the person's own skills folder", () => {
    const port = antigravityPluginSkills('linux');
    assert.equal(port.host, 'antigravity-cli');
    assert.equal(port.folder('/srv/people/ada'), '/srv/people/ada/.gemini/config/plugins/teamrig/skills');
    assert.equal(antigravityPluginSkills('win32').folder('E:\\people\\ada'), 'E:\\people\\ada\\.gemini\\config\\plugins\\teamrig\\skills');
  });

  it('names the plugin.json beside the skills folder that makes it a plugin Antigravity loads', () => {
    const markers = antigravityPluginSkills('linux').markers?.('/srv/people/ada') ?? [];
    assert.equal(markers.length, 1);
    assert.equal(markers[0]?.path, '/srv/people/ada/.gemini/config/plugins/teamrig/plugin.json');
    assert.deepEqual(JSON.parse(markers[0]?.text ?? ''), { name: 'teamrig' });
    assert.equal(antigravityPluginSkills('win32').markers?.('E:\\people\\ada')[0]?.path, 'E:\\people\\ada\\.gemini\\config\\plugins\\teamrig\\plugin.json');
  });

  it('tells the person a new session or /skills reload loads the new skills', () => {
    assert.deepEqual(antigravityPluginSkills('linux').afterWrite, ['Antigravity reads its plugins when a session starts: start a new Antigravity session (or run /skills reload) to load the new skills']);
  });
});

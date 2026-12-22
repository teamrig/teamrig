import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { opencodePluginSkills } from './plugin-skills.ts';

describe("OpenCode's skills folder for teamrig's plugin skills", () => {
  it('puts teamrig skills in their own folder below the config skills, leaving the person\'s own skills beside them', () => {
    const linux = opencodePluginSkills({}, 'linux');
    assert.equal(linux.host, 'opencode');
    assert.equal(linux.folder('/srv/ada'), '/srv/ada/.config/opencode/skills/teamrig');
    assert.equal(linux.folder('/srv/ada') === '/srv/ada/.config/opencode/skills', false);
    const windows = opencodePluginSkills({}, 'win32');
    assert.equal(windows.folder('D:\\home\\ada'), 'D:\\home\\ada\\.config\\opencode\\skills\\teamrig');
    const moved = opencodePluginSkills({ OPENCODE_CONFIG_DIR: '/cfg' }, 'linux');
    assert.equal(moved.folder('/srv/ada'), '/cfg/skills/teamrig');
    assert.equal(moved.folder('/srv/ada') === '/cfg/skills', false);
  });

  it('asks for a new OpenCode session after writing skills and needs no marker file', () => {
    const port = opencodePluginSkills({}, 'linux');
    assert.equal(port.markers, undefined);
    assert.ok(port.afterWrite.some((line) => /new OpenCode session/u.test(line)));
  });
});

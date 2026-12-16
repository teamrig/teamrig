import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostPaths } from './paths.ts';

describe('OpenCode paths', () => {
  it('puts the config, data and plugin folders where the live 2.5.1 run showed them on Windows', () => {
    const paths = hostPaths({}, 'win32');
    const home = 'D:\\home\\ada';
    assert.equal(paths.home(home), 'D:\\home\\ada\\.config\\opencode');
    assert.equal(paths.userSettings(home), 'D:\\home\\ada\\.config\\opencode\\opencode.json');
    assert.equal(paths.pluginsFolder(home), 'D:\\home\\ada\\.config\\opencode\\plugins');
    assert.equal(paths.skills(home), 'D:\\home\\ada\\.config\\opencode\\skills');
    assert.equal(paths.loginFile(home), 'D:\\home\\ada\\.local\\share\\opencode\\auth.json');
    assert.equal(paths.transcriptsFolder(home), undefined);
  });

  it('moves the config folder alone when OPENCODE_CONFIG_DIR is set', () => {
    const paths = hostPaths({ OPENCODE_CONFIG_DIR: 'D:\\agents\\oc' }, 'win32');
    assert.equal(paths.home('D:\\home\\ada'), 'D:\\agents\\oc');
    assert.equal(paths.userSettings('D:\\home\\ada'), 'D:\\agents\\oc\\opencode.json');
    assert.equal(paths.pluginsFolder('D:\\home\\ada'), 'D:\\agents\\oc\\plugins');
  });

  it('follows an absolute XDG_CONFIG_HOME, and ignores one that is relative', () => {
    assert.equal(hostPaths({ XDG_CONFIG_HOME: '/srv/conf' }, 'linux').home('/srv/ada'), '/srv/conf/opencode');
    assert.equal(hostPaths({ XDG_CONFIG_HOME: 'relative' }, 'linux').home('/srv/ada'), '/srv/ada/.config/opencode');
  });

  it('reads AGENTS.md and a lone CLAUDE.md in a project and nowhere else', () => {
    const paths = hostPaths({}, 'linux');
    assert.deepEqual(paths.folderInstructions('/work/app'), ['/work/app/AGENTS.md', '/work/app/CLAUDE.md']);
    assert.deepEqual(paths.folderSettings('/work/app').map((file) => file.path), [
      '/work/app/opencode.json',
      '/work/app/opencode.jsonc',
      '/work/app/.opencode/opencode.json',
      '/work/app/.opencode/opencode.jsonc',
    ]);
  });

  it('answers every other folder, and none of the places OpenCode does not keep', () => {
    const paths = hostPaths({ XDG_DATA_HOME: '/srv/data' }, 'linux');
    assert.equal(paths.worktrees('/work'), undefined);
    assert.equal(paths.worktreeRepo('/work'), undefined);
    assert.equal(paths.userInstructions('/srv/ada'), '/srv/ada/.config/opencode/AGENTS.md');
    assert.equal(paths.userRules('/srv/ada'), '/srv/ada/.config/opencode/rules');
    assert.equal(paths.projectRules('/work/app'), '/work/app/.opencode/rules');
    assert.equal(paths.projectSkills('/work/app'), '/work/app/.opencode/skills');
    assert.equal(paths.userAgents('/srv/ada'), '/srv/ada/.config/opencode/agents');
    assert.equal(paths.projectAgents('/work/app'), '/work/app/.opencode/agents');
    assert.deepEqual(paths.userSetupExtras('/srv/ada'), []);
    assert.deepEqual(paths.projectSetupExtras('/work/app'), []);
    assert.equal(paths.memoryFolder('/srv/ada', '/work/app'), undefined);
    assert.equal(paths.memoryIndex('/srv/ada', '/work/app'), undefined);
    assert.equal(paths.memoryFolders('/srv/ada'), undefined);
    assert.equal(paths.scratchpads('/tmp'), undefined);
    assert.equal(paths.scratchpadOf('/tmp/x', '/tmp'), undefined);
    assert.equal(paths.planFile('/srv/ada', 'p'), undefined);
    assert.equal(paths.shellSnapshots('/srv/ada'), undefined);
    assert.equal(paths.loginFile('/srv/ada'), '/srv/data/opencode/auth.json');
  });
});

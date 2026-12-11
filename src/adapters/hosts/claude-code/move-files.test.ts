import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { hostMoveFiles } from './move-files.ts';
import { hostPaths } from './paths.ts';

const USER_HOME = join('/', 'people', 'sam');
const APP = join('/', 'work', 'app');
const SITE = join('/', 'work', 'site');

const moves = hostMoveFiles(hostPaths({}, process.platform));

describe("the Claude Code files a team's move carries", () => {
  it("names each project's memory folder by the project's name, and the team's skills by their prefixes", () => {
    const folders = moves.folders({ userHome: USER_HOME, projects: new Map([['app', APP], ['site', SITE]]), skillPrefixes: ['tr-', 'team-'] });
    assert.deepEqual(folders, [
      { kind: 'project-memory', project: 'app', folder: join(USER_HOME, '.claude', 'projects', APP.replace(/[^A-Za-z0-9]/g, '-'), 'memory'), namePrefixes: undefined },
      { kind: 'project-memory', project: 'site', folder: join(USER_HOME, '.claude', 'projects', SITE.replace(/[^A-Za-z0-9]/g, '-'), 'memory'), namePrefixes: undefined },
      { kind: 'team-skill', project: undefined, folder: join(USER_HOME, '.claude', 'skills'), namePrefixes: ['tr-', 'team-'] },
    ]);
  });

  it("names the new machine's memory folder from the project's new folder, so a moved project needs no hand rename", () => {
    const moved = join('/', 'srv', 'app');
    const [memory] = moves.folders({ userHome: USER_HOME, projects: new Map([['app', moved]]), skillPrefixes: [] });
    assert.equal(memory?.folder, join(USER_HOME, '.claude', 'projects', moved.replace(/[^A-Za-z0-9]/g, '-'), 'memory'));
  });

  it('carries no skills folder for a team with no skill prefix, so none of the person\'s own skills moves', () => {
    assert.deepEqual(moves.folders({ userHome: USER_HOME, projects: new Map(), skillPrefixes: [] }), []);
  });

  it('follows CLAUDE_CONFIG_DIR to the folder Claude Code really reads', () => {
    const config = join('/', 'cfg');
    const folders = hostMoveFiles(hostPaths({ CLAUDE_CONFIG_DIR: config }, process.platform)).folders({ userHome: USER_HOME, projects: new Map(), skillPrefixes: ['tr-'] });
    assert.deepEqual(folders, [{ kind: 'team-skill', project: undefined, folder: join(config, 'skills'), namePrefixes: ['tr-'] }]);
  });

  it('names a folder after a path as Claude Code names a project folder: every char but a letter or digit made -', () => {
    assert.equal(moves.folderName?.('D:\\u\\a\\.teamrig'), 'D--u-a--teamrig');
    assert.equal(moves.folderName?.('/srv/a/my app'), '-srv-a-my-app');
  });
});

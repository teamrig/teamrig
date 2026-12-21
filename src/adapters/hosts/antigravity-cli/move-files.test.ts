import { posix, win32 } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hostMoveFiles } from './move-files.ts';
import { hostPaths } from './paths.ts';

describe('antigravity hostMoveFiles', () => {
  it('carries only team-prefixed skills under the user config folder on posix', () => {
    const userHome = posix.join('/', 'people', 'sam');
    const move = hostMoveFiles(hostPaths('linux'));
    assert.equal(move.folderName, undefined);
    const folders = move.folders({
      userHome,
      projects: new Map([
        ['api', posix.join('/', 'repos', 'api')],
        ['web', posix.join('/', 'repos', 'web')],
      ]),
      skillPrefixes: ['team-', 'lead-'],
    });
    assert.deepEqual(folders, [
      { kind: 'team-skill', project: undefined, folder: posix.join(userHome, '.gemini', 'config', 'skills'), namePrefixes: ['team-', 'lead-'] },
    ]);
  });

  it('uses Windows path separators on win32', () => {
    const userHome = win32.join('C:', 'people', 'sam');
    const move = hostMoveFiles(hostPaths('win32'));
    const folders = move.folders({
      userHome,
      projects: new Map([['api', win32.join('C:', 'repos', 'api')]]),
      skillPrefixes: ['team-'],
    });
    assert.deepEqual(folders, [
      { kind: 'team-skill', project: undefined, folder: win32.join(userHome, '.gemini', 'config', 'skills'), namePrefixes: ['team-'] },
    ]);
  });

  it('carries nothing when the team names no skill prefixes, even with projects configured', () => {
    const move = hostMoveFiles(hostPaths('linux'));
    assert.deepEqual(
      move.folders({
        userHome: posix.join('/', 'people', 'sam'),
        projects: new Map([['api', posix.join('/', 'repos', 'api')]]),
        skillPrefixes: [],
      }),
      [],
    );
  });
});

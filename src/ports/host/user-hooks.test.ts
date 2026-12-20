import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { takenByMerge, takenByRemoval, teamrigLine, type HookLauncher } from './user-hooks.ts';

const POSIX_LAUNCHER: HookLauncher = {
  path: '/people/ada/.teamrig/bin/teamrig.mjs',
  entryFlag: '--launcher-entry',
  eventFlag: '--launcher-event',
  entries: new Map([
    ['dist/cli/main.js', 'main'],
    ['dist/cli/guard-main.js', 'guard'],
  ]),
};

const WIN_LAUNCHER: HookLauncher = {
  ...POSIX_LAUNCHER,
  path: 'C:\\people\\ada\\.teamrig\\bin\\teamrig.mjs',
};

describe('hook-launcher-line', () => {
  it('recognizes launcher-form lines for known entries and rejects malformed or unknown ones', () => {
    const taken = takenByMerge(POSIX_LAUNCHER);
    assert.deepEqual(
      teamrigLine([POSIX_LAUNCHER.path, '--launcher-entry', 'main', '--launcher-event', 'SessionStart', 'hook', 'session-start'], taken),
      { entry: 'main', rest: ['hook', 'session-start'] },
    );
    assert.deepEqual(
      teamrigLine(['/other/home/.teamrig/bin/teamrig.mjs', '--launcher-entry', 'guard', '--launcher-event', 'PreToolUse', 'hook', 'guards'], taken),
      { entry: 'guard', rest: ['hook', 'guards'] },
    );
    assert.equal(teamrigLine([], taken), undefined);
    assert.equal(teamrigLine([POSIX_LAUNCHER.path, '--launcher-entry', 'unknown', '--launcher-event', 'Stop', 'hook', 'stop'], taken), undefined);
    assert.equal(teamrigLine([POSIX_LAUNCHER.path, '--wrong', 'main', '--launcher-event', 'Stop', 'hook', 'stop'], taken), undefined);
    assert.equal(teamrigLine([POSIX_LAUNCHER.path, '--launcher-entry', 'main', '--wrong', 'Stop', 'hook', 'stop'], taken), undefined);
    assert.equal(teamrigLine([POSIX_LAUNCHER.path, '--launcher-entry', 'main', '--launcher-event'], taken), undefined);
  });

  it('recognizes POSIX and Windows plugin-folder lines under merge, and rejects unrelated scripts', () => {
    const taken = takenByMerge(POSIX_LAUNCHER);
    assert.deepEqual(
      teamrigLine(['/people/ada/.teamrig/versions/0.522.0/dist/cli/main.js', 'hook', 'session-start'], taken),
      { entry: 'main', rest: ['hook', 'session-start'] },
    );
    assert.deepEqual(
      teamrigLine(['C:\\people\\ada\\.teamrig\\versions\\0.522.0\\dist\\cli\\guard-main.js', 'hook', 'guards'], taken),
      { entry: 'guard', rest: ['hook', 'guards'] },
    );
    assert.equal(teamrigLine(['/people/ada/my-script.js', 'hook', 'session-start'], taken), undefined);
  });

  it('under removal takes only the exact kit home launcher path and leaves other homes and plugin-folder lines alone', () => {
    const posixRemoval = takenByRemoval(POSIX_LAUNCHER, 'linux');
    assert.deepEqual(
      teamrigLine(['/people/ada/.teamrig/bin/../bin/teamrig.mjs', '--launcher-entry', 'main', '--launcher-event', 'Stop', 'hook', 'stop'], posixRemoval),
      { entry: 'main', rest: ['hook', 'stop'] },
    );
    assert.equal(
      teamrigLine(['/scratch/.teamrig/bin/teamrig.mjs', '--launcher-entry', 'main', '--launcher-event', 'Stop', 'hook', 'stop'], posixRemoval),
      undefined,
    );
    assert.equal(
      teamrigLine(['/people/ada/.teamrig/versions/0.522.0/dist/cli/main.js', 'hook', 'stop'], posixRemoval),
      undefined,
    );

    const winRemoval = takenByRemoval(WIN_LAUNCHER, 'win32');
    assert.deepEqual(
      teamrigLine(['c:/people/ADA/.teamrig/bin/teamrig.mjs', '--launcher-entry', 'guard', '--launcher-event', 'PreToolUse', 'hook', 'guards'], winRemoval),
      { entry: 'guard', rest: ['hook', 'guards'] },
    );
    assert.equal(
      teamrigLine(['D:\\other\\.teamrig\\bin\\teamrig.mjs', '--launcher-entry', 'guard', '--launcher-event', 'PreToolUse', 'hook', 'guards'], winRemoval),
      undefined,
    );
  });
});

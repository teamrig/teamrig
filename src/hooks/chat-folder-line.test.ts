import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { namesChatFolder } from './chat-folder-line.ts';
import type { TeamFolderEnv } from './team-folder-line.ts';

const LINUX: TeamFolderEnv = { cwd: '/w', platform: 'linux', configPath: undefined };
const WINDOWS: TeamFolderEnv = { cwd: 'C:/w', platform: 'win32', configPath: undefined };
const KIT: TeamFolderEnv = { ...LINUX, configPath: '/srv/kit/teams/shop/config.json' };

describe('namesChatFolder (#2806)', () => {
  it('holds a line that names state/chat and reaches a team folder, whichever slash, in any reading', () => {
    for (const line of [
      'echo {} > /srv/kit/teams/shop/state/chat/outbox.json',
      'cat /srv/kit/teams/shop/state/chat/notices.jsonl',
      'rm -r /u/.teamrig/teams/shop/state/chat',
      'cd /srv/kit/teams/shop && cp x state/chat/outbox.json',
      'cp x /srv/kit/teams/shop/state/./chat/outbox.json',
      'Copy-Item x "$env:TEAMRIG_HOME\\teams\\shop\\State\\Chat\\outbox.json"',
      'copy x C:\\u\\.teamrig\\teams\\shop\\state\\chat.\\outbox.json',
    ]) {
      assert.equal(namesChatFolder([line], '/w', LINUX), true, line);
    }
    assert.equal(namesChatFolder(['a', 'rm teams/shop/state/chat/x'], '/w', LINUX), true, 'a reading');
  });

  it('holds a line that names state/chat from a team folder, the teams folder or the kit home', () => {
    for (const cwd of ['/srv/kit/teams/shop', '/srv/kit/teams/shop/handover', '/srv/kit/teams', '/srv/kit']) {
      assert.equal(namesChatFolder(['cp x shop/state/chat/outbox.json'], cwd, KIT), true, cwd);
    }
    assert.equal(namesChatFolder(['cp x state/chat/outbox.json'], '/srv/kit/portfolios', KIT), false);
  });

  it("holds a line that names chat from a team's state folder, which it runs in or changes into", () => {
    assert.equal(namesChatFolder(['cp x chat/outbox.json'], '/srv/kit/teams/shop/state', LINUX), true);
    assert.equal(namesChatFolder(['cp x ../chat/outbox.json'], '/srv/kit/teams/shop/state/archive', LINUX), true);
    for (const line of [
      'cd /srv/kit/teams/shop/state && echo {} > chat/outbox.json',
      'cd "/srv/kit/teams/shop/state/"; cd chat; cp /w/x outbox.json',
      'tar -C /srv/kit/teams/shop/state -xf a.tar chat',
      'Set-Location C:\\u\\kit\\teams\\shop\\state; Add-Content chat\\outbox.json x',
    ]) {
      assert.equal(namesChatFolder([line], '/w', LINUX), true, line);
    }
  });

  it('holds any line run from inside the folder', () => {
    assert.equal(namesChatFolder(['cp /w/x outbox.json'], '/srv/kit/teams/shop/state/chat', LINUX), true);
    assert.equal(namesChatFolder(['copy x outbox.json'], 'C:\\u\\kit\\teams\\shop\\state\\Chat', WINDOWS), true);
  });

  it("passes a project's own chat folder, where no team's folder is in reach", () => {
    for (const line of ['ls src/chat', 'cat src/state/chat/store.ts', 'npm test -- chat', 'git add src/chat docs/chat.md', 'mkdir -p state/chat']) {
      assert.equal(namesChatFolder([line], '/w', LINUX), false, line);
    }
    assert.equal(namesChatFolder(['cat chat/outbox.ts'], '/w/state', LINUX), false, "a project's state folder");
  });

  it("passes a line on a team's other files, the word chat on it too, and another name", () => {
    for (const line of [
      'grep chat /srv/kit/teams/shop/state/events.jsonl',
      'cat /u/.teamrig/teams/shop/rules.md src/chat/outbox.ts',
      'cat /srv/kit/teams/shop/state/chat.md',
      'ls /srv/kit/teams/shop/state/chats',
      'ls /srv/kit/teams/shop/state/my-chat',
      'ls /srv/kit/teams/shop/my-state/chat',
      'ls /srv/kit/teams/shop/state',
    ]) {
      assert.equal(namesChatFolder([line], '/w', LINUX), false, line);
    }
    assert.equal(namesChatFolder(['teamrig add --title "Fix the chat digest"'], '/srv/kit/teams/shop', LINUX), false, 'from a team folder');
  });
});

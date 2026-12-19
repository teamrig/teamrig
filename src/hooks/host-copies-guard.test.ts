import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isHostCopy, namesHostCopies, type HostCopiesEnv } from './host-copies-guard.ts';

/** An environment whose existing paths are `real`'s keys, each with the path it leads to. */
function env(platform: NodeJS.Platform, real: Readonly<Record<string, string>> = {}, configPath: string | undefined = undefined): HostCopiesEnv {
  return {
    cwd: platform === 'win32' ? 'C:/w' : '/w',
    platform,
    configPath,
    canonical: (path) => Promise.resolve(real[path.replaceAll('\\', '/')]),
  };
}

const LINUX = env('linux');
const WINDOWS = env('win32');

describe('isHostCopy', () => {
  it('holds every path in a team folder of host copies, the folder and a file not made yet included', async () => {
    for (const path of ['/srv/kit/teams/shop/terminal-hosts', '/srv/kit/teams/shop/terminal-hosts/ab12/bin/host', '/u/.teamrig/teams/other/terminal-hosts/ab12.json', '/srv/kit/teams/shop/out/../terminal-hosts/x', '/u/kit/teams/shop/Terminal-Hosts/x']) {
      assert.equal(await isHostCopy(path, '/w', LINUX), true, path);
    }
    assert.equal(await isHostCopy('terminal-hosts/x', '/srv/kit/teams/shop', LINUX), true, 'from the team folder');
    assert.equal(await isHostCopy('x', '/srv/kit/teams/shop/terminal-hosts', LINUX), true, 'from the folder');
  });

  it('holds each Windows spelling of one', async () => {
    const spellings = [
      'C:\\u\\.teamrig\\teams\\shop\\terminal-hosts\\ab12\\host.exe',
      'C:/u/.teamrig/teams/shop/TERMIN~1/ab12/host.exe',
      '/c/u/.teamrig/teams/shop/terminal-hosts/x',
      'C:/u/.teamrig/teams/shop/terminal-hosts./x',
      'C:/u/.teamrig/teams/shop/terminal-hosts/x:s',
      'C:/u/.teamrig/teams/shop/terminal-hosts::$INDEX_ALLOCATION/x',
      '\\\\?\\C:\\u\\.teamrig\\teams\\shop\\terminal-hosts\\x',
    ];
    for (const path of spellings) {
      assert.equal(await isHostCopy(path, 'C:/w', WINDOWS), true, path);
    }
  });

  it('holds a path through a link, of a file there and of one to be made', async () => {
    const linked = env('linux', { '/w/copies': '/u/kit/teams/shop/terminal-hosts', '/w/shop': '/u/kit/teams/shop', '/w/one': '/u/kit/teams/shop/terminal-hosts/ab12/host', '/': '/' });
    for (const path of ['/w/one', '/w/copies/new/host', '/w/shop/terminal-hosts/new']) {
      assert.equal(await isHostCopy(path, '/w', linked), true, path);
    }
    assert.equal(await isHostCopy('/w/shop/notes.md', '/w', linked), false);
    const onWindows = env('win32', { 'C:/w/copies': 'C:\\u\\kit\\teams\\shop\\terminal-hosts' });
    assert.equal(await isHostCopy('C:/w/copies/new/host.exe', 'C:/w', onWindows), true);
  });

  it('passes every other path, where nothing above it is there too', async () => {
    for (const path of ['/w/src/terminal-hosts/x.ts', '/u/kit/teams/shop/terminal-hosts.md', '/u/kit/teams/shop/my-terminal-hosts/x', '/u/kit/teams/shop/out/terminal-hosts', 'notes.md']) {
      assert.equal(await isHostCopy(path, '/w', LINUX), false, path);
    }
    assert.equal(await isHostCopy('D:/x/y', 'C:/w', WINDOWS), false);
  });
});

describe('namesHostCopies', () => {
  it('holds a line that names the folder and reaches a team folder, whichever slash, in any reading', () => {
    for (const line of [
      'rm -r /u/kit/teams/shop/terminal-hosts',
      'cp host /srv/kit/teams/shop/terminal-hosts/ab12/host',
      'cd /srv/kit/teams/shop && echo x > terminal-hosts/x',
      'Copy-Item x "$env:TEAMRIG_HOME\\x\\Terminal-Hosts"',
      'copy x C:\\u\\.teamrig\\teams\\shop\\TERMIN~1\\x',
      'copy x C:\\u\\.teamrig\\teams\\shop\\terminal-hosts.\\x',
    ]) {
      assert.equal(namesHostCopies([line], '/w', LINUX), true, line);
    }
    assert.equal(namesHostCopies(['a', 'rm teams/shop/terminal-hosts/x'], '/w', LINUX), true, 'a reading');
  });

  it('holds a line that names the folder from a team folder, the teams folder or the kit home', () => {
    const kit = env('linux', {}, '/srv/kit/teams/shop/config.json');
    for (const cwd of ['/srv/kit/teams/shop', '/srv/kit/teams/shop/out', '/srv/kit/teams', '/srv/kit']) {
      assert.equal(namesHostCopies(['find . -path "*terminal-hosts*"'], cwd, kit), true, cwd);
    }
    assert.equal(namesHostCopies(['ls terminal-hosts'], '/srv/kit', LINUX), false, 'a kit home not known');
    assert.equal(namesHostCopies(['ls terminal-hosts'], '/srv/kit/portfolios', kit), false);
  });

  it('holds any line run from inside the folder', () => {
    assert.equal(namesHostCopies(['echo x > ab12/host'], '/u/kit/teams/shop/terminal-hosts', LINUX), true);
    assert.equal(namesHostCopies(['echo x > host'], 'C:\\u\\kit\\teams\\shop\\terminal-hosts\\ab12', WINDOWS), true);
  });

  it('passes another folder of the name, another name, and a line with no team folder in reach', () => {
    for (const line of ['ls src/terminal-hosts', 'cat /srv/kit/teams/shop/terminal-hosts.md', 'cat teams/shop/my-terminal-hosts/x', 'teamrig owner pin example-host', 'git log --grep terminal-hosts']) {
      assert.equal(namesHostCopies([line], '/w', LINUX), false, line);
    }
  });
});

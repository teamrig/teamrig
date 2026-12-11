import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostSource } from '../composition/host-ports.ts';
import type { MoveScope } from '../ports/host/index.ts';
import { bareHost } from '../testing/bare-host.ts';
import { shippedHost } from '../testing/host.ts';
import { hostFolderNamings } from './host-folder-namings.ts';

/** A host whose move files port carries no folder and names folders after a path by `folderName`, if given. */
function movingHost(folderName?: (path: string) => string): HostSource {
  const folders = (_scope: MoveScope): [] => [];
  return () => ({ ...bareHost(), moveFiles: folderName === undefined ? { folders } : { folders, folderName } });
}

describe("the AI CLIs' folder names a team move rewrites", () => {
  it('holds each shipped host that names a folder after a path, by its id, and leaves out one that names none or moves no file', () => {
    const upper = (path: string): string => path.toUpperCase();
    const namings = hostFolderNamings({
      shippedHosts: {
        naming: shippedHost(movingHost(upper)),
        plain: shippedHost(movingHost()),
        bare: shippedHost(() => bareHost()),
      },
      env: {},
      platform: 'linux',
    });
    assert.deepEqual([...namings.keys()], ['naming']);
    assert.equal(namings.get('naming')?.('/srv/a'), '/SRV/A');
  });

  it('builds each host for the run\'s environment and platform', () => {
    const seen: string[] = [];
    const source: HostSource = (given) => {
      seen.push(`${given.platform}:${given.env['X'] ?? ''}`);
      return bareHost();
    };
    hostFolderNamings({ shippedHosts: { one: shippedHost(source) }, env: { X: 'y' }, platform: 'win32' });
    assert.ok(seen.includes('win32:y'));
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostSource } from '../composition/host-ports.ts';
import { KIT_NAME } from '../core/home.ts';
import { bareHost } from '../testing/bare-host.ts';
import { secretFilesOf } from './secret-files.ts';

/** The kit home's own secret files in `folder`: the serve record, the hook key and the wake tokens, each with its temporary copy. */
const kitSecretsIn = (folder: string): readonly string[] =>
  ['serve.json', 'serve-hook.key', 'host-tokens.json'].flatMap((name) => [`${folder}/${name}`, `${folder}/${name}.*`, `${folder}/${name}.[0-9]*.tmp`]);

const KIT_SECRET_FILES = kitSecretsIn(`~/.${KIT_NAME}`);

/** A host that tells no secret file of its own. */
const SILENT: HostSource = () => bareHost();

/** A host that tells one file of its own, one the kit already lists, and one named outright. */
const TELLING: HostSource = () => ({
  ...bareHost(),
  secrets: { secretFiles: () => ['~/.agent/login.json', '~/.teamrig/serve.json'], namedFiles: () => ['**/login.json'] },
});

describe('secretFilesOf', () => {
  it("keeps the kit home's own secret files under a host that tells none, at the default place and where TEAMRIG_HOME moves it (T7185)", () => {
    assert.deepEqual(secretFilesOf({ host: SILENT, shippedHosts: {}, env: {}, platform: 'linux' }).secretFiles(), KIT_SECRET_FILES);
    assert.deepEqual(secretFilesOf({ host: SILENT, shippedHosts: {}, env: { TEAMRIG_HOME: '/srv/kit/' }, platform: 'linux' }).secretFiles(), [...KIT_SECRET_FILES, ...kitSecretsIn('/srv/kit')]);
    assert.deepEqual(secretFilesOf({ host: SILENT, shippedHosts: {}, env: { TEAMRIG_HOME: 'D:\\kit' }, platform: 'win32' }).secretFiles(), [...KIT_SECRET_FILES, ...kitSecretsIn('D:/kit')]);
    assert.deepEqual(secretFilesOf({ host: SILENT, shippedHosts: {}, env: { TEAMRIG_HOME: 'relative/kit' }, platform: 'linux' }).secretFiles(), KIT_SECRET_FILES, 'a relative home names no place');
  });

  it("lists the kit's files ahead of the hosts', each glob once, and passes the hosts' outright names on", () => {
    const secrets = secretFilesOf({ host: TELLING, shippedHosts: {}, env: {}, platform: 'linux' });
    assert.deepEqual(secrets.secretFiles(), [...KIT_SECRET_FILES, '~/.agent/login.json']);
    assert.deepEqual(secrets.namedFiles?.(), ['**/login.json']);
    assert.deepEqual(secretFilesOf({ host: SILENT, shippedHosts: {}, env: {}, platform: 'linux' }).namedFiles?.(), []);
  });
});

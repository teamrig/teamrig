import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import { antigravityUserHooks } from '../adapters/hosts/antigravity-cli/user-hooks.ts';
import type { HostSource } from '../composition/host-ports.ts';
import { isUnsupported } from '../ports/host/index.ts';
import { SHIPPED_HOST, shippedHost } from '../testing/host.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { projectRulesOf } from './project-rules.ts';

const PROJECT = posix.join('/', 'work', 'app');

/** A host reading only AGENTS.md and GEMINI.md in a folder, its user-hooks port asking for the others at start (T6158). */
const START_HOST: HostSource = (given) => {
  const shipped = SHIPPED_HOST(given);
  const { paths } = shipped;
  if (isUnsupported(paths)) throw new Error('the shipped host has a paths port');
  return {
    ...shipped,
    paths: { ...paths, folderInstructions: (folder) => [posix.join(folder, 'AGENTS.md'), posix.join(folder, 'GEMINI.md')] },
    // The shipped host keeps no user hooks file, so the start host takes the adapter that asks for them at start.
    userHooks: { ...antigravityUserHooks(given.platform), host: 'start-cli' },
  };
};

const shippedHosts = { shipped: shippedHost(SHIPPED_HOST), start: shippedHost(START_HOST) };

function runtimeOn(host: HostSource, files: Readonly<Record<string, string>>, platform: 'linux' | 'win32' = 'linux') {
  return { host, shippedHosts, env: {}, platform, files: new MemoryFiles(files) };
}

const FILES = {
  [posix.join(PROJECT, 'CLAUDE.md')]: 'Ship small.',
  [posix.join(PROJECT, 'AGENTS.md')]: 'Read by the host itself.',
};

describe('projectRulesOf (T6158)', () => {
  it("reads the team's other hosts' files in the session's folder that the host cannot, and leaves out those it reads and those not there", async () => {
    const rules = await projectRulesOf(runtimeOn(START_HOST, FILES), ['start', 'shipped'], PROJECT);
    assert.deepEqual(rules, [{ ancestor: undefined, project: 'CLAUDE.md', path: posix.join(PROJECT, 'CLAUDE.md'), text: 'Ship small.' }]);
  });

  it('joins paths with win32 separators on Windows and skips instruction names the running host already reads', async () => {
    const winProject = 'C:\\work\\app';
    const winFiles = {
      [win32.join(winProject, 'CLAUDE.md')]: 'Ship small.',
      [win32.join(winProject, 'AGENTS.md')]: 'Shared name.',
    };
    const peerWithSharedName: HostSource = (given) => {
      const shipped = SHIPPED_HOST(given);
      const { paths } = shipped;
      if (isUnsupported(paths)) throw new Error('the shipped host has a paths port');
      return {
        ...shipped,
        paths: { ...paths, folderInstructions: (folder) => [win32.join(folder, 'AGENTS.md'), win32.join(folder, 'CLAUDE.md')] },
      };
    };
    const runtime = {
      ...runtimeOn(START_HOST, winFiles, 'win32'),
      shippedHosts: { ...shippedHosts, peer: shippedHost(peerWithSharedName) },
    };
    const rules = await projectRulesOf(runtime, ['start', 'peer'], winProject);
    assert.deepEqual(rules, [{ ancestor: undefined, project: 'CLAUDE.md', path: win32.join(winProject, 'CLAUDE.md'), text: 'Ship small.' }]);
  });

  it('reads none for a team listing no other host, a host that does not ask for them, or a start with no folder', async () => {
    assert.deepEqual(await projectRulesOf(runtimeOn(START_HOST, FILES), ['start'], PROJECT), []);
    assert.deepEqual(await projectRulesOf(runtimeOn(SHIPPED_HOST, FILES), ['shipped', 'start'], PROJECT), []);
    assert.deepEqual(await projectRulesOf(runtimeOn(START_HOST, FILES), ['start', 'shipped'], undefined), []);
  });
});

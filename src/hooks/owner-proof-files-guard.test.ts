import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { teamPaths } from '../core/home.ts';
import type { FileRoutes } from '../ports/host/index.ts';
import { editEventOf, hookEventOf } from '../testing/host.ts';
import { namesOwnerProofFile, ownerProofFilesGuardReply, type OwnerProofFiles, type OwnerProofFilesEnv } from './owner-proof-files-guard.ts';
import type { TeamFolderEnv } from './team-folder-line.ts';

const FILES = ['owner-acts.jsonl', 'owner-proof-nonces.json', 'owner-proof-enrolment.json'];
const STATE = 'C:/u/.teamrig/teams/app/state';
/** A state folder its team's config moved out of `teams`. */
const MOVED = 'D:/shared/web-state';
const HOST_ROUTES: FileRoutes = { read: 'the Read tool', search: 'the Grep tool' };

function filesIn(state: string): OwnerProofFiles {
  return {
    ownerActs: `${state}/owner-acts.jsonl`,
    ownerProofNonces: `${state}/owner-proof-nonces.json`,
    ownerProofEnrolment: `${state}/owner-proof-enrolment.json`,
  };
}

/** The real path of each spelling the fake filesystem knows, keyed by one slash and any case. */
const REAL: Readonly<Record<string, string>> = {
  'c:/': 'C:/',
  'd:/': 'D:/',
  'c:/w': 'C:/w',
  [STATE.toLowerCase()]: STATE,
  // A link to the state folder, and one straight to the log.
  'c:/w/st': STATE,
  'c:/w/notes.jsonl': `${STATE}/owner-acts.jsonl`,
};

function env(options: { readonly reads?: string[]; readonly fileRoutes?: FileRoutes | undefined } = {}): OwnerProofFilesEnv {
  return {
    cwd: 'C:/w',
    platform: 'win32',
    teams: [filesIn(STATE), filesIn(MOVED)],
    canonical: (path) => {
      options.reads?.push(path);
      return Promise.resolve(REAL[path.replaceAll('\\', '/').toLowerCase()]);
    },
    fileRoutes: 'fileRoutes' in options ? options.fileRoutes : HOST_ROUTES,
  };
}

async function reasonOf(file_path: string, guardEnv: OwnerProofFilesEnv = env(), cwd = 'C:/w'): Promise<string | undefined> {
  const event = hookEventOf({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path, content: 'x' }, cwd });
  const reply = await ownerProofFilesGuardReply(event, guardEnv);
  if (reply === undefined) {
    return undefined;
  }
  assert.equal(reply.verdict?.kind, 'deny');
  assert.deepEqual(reply.verdict.reached, [file_path]);
  return reply.verdict.reason;
}

describe('ownerProofFilesGuardReply (T7863)', () => {
  it("refuses a file tool's write of each file, in a state folder the config moved too", async () => {
    for (const file of FILES) {
      for (const state of [STATE, MOVED]) {
        assert.match((await reasonOf(`${state}/${file}`)) ?? '', /^teamrig owner proof guard: this Write writes .+, a file of a team's owner proofs\. /, `${state}/${file}`);
      }
    }
  });

  it('refuses every spelling that reaches a file: case, slashes, dots, a short name, a Git Bash drive, a stream', async () => {
    for (const path of [
      'C:\\U\\.teamrig\\Teams\\App\\State\\Owner-Acts.JSONL',
      `${STATE}/../state/./owner-acts.jsonl`,
      `${STATE}/owner-acts.jsonl..`,
      `${STATE}/OWNER-~1.JSO`,
      'C:/u/TEAMRI~1/teams/app/state/owner-proof-nonces.json',
      '/c/u/.teamrig/teams/app/state/owner-proof-nonces.json',
      `${STATE}/owner-acts.jsonl:s`,
    ]) {
      assert.match((await reasonOf(path)) ?? '', /^teamrig owner proof guard: /, path);
    }
    assert.match((await reasonOf('state/owner-acts.jsonl', env(), 'C:/u/.teamrig/teams/app')) ?? '', /^teamrig owner proof guard: /, 'relative');
  });

  it('refuses a write through a link to the folder or to the file', async () => {
    for (const path of ['C:/w/st/owner-proof-enrolment.json', 'C:/w/notes.jsonl']) {
      assert.match((await reasonOf(path)) ?? '', /a file of a team's owner proofs/, path);
    }
  });

  it('refuses a device or share path by the file name, which no text ties to one file', async () => {
    assert.match((await reasonOf('\\\\?\\C:\\u\\.teamrig\\teams\\app\\state\\owner-acts.jsonl')) ?? '', /through a device path, a spelling the guard cannot hold to one file/);
    assert.match((await reasonOf('\\\\host\\share\\owner-proof-nonces.json')) ?? '', /through a network share path/);
    assert.equal(await reasonOf('\\\\host\\share\\notes.json'), undefined);
  });

  it('refuses a patch when any file it writes is held', async () => {
    const files = ['C:/w/a.ts', `${STATE}/owner-acts.jsonl`].map((path) => ({ path, texts: [], change: undefined }));
    const reply = await ownerProofFilesGuardReply(editEventOf({ cwd: 'C:/w' }, files), env());
    assert.equal(reply?.verdict?.kind, 'deny');
  });

  it("passes a file of the name elsewhere, the state folder's other files, a read and a shell line", async () => {
    for (const path of ['C:/w/owner-acts.jsonl', 'C:/w/fixtures/owner-proof-nonces.json', `${STATE}/owner-acts.jsonl.md`, `${STATE}/events.jsonl`]) {
      assert.equal(await reasonOf(path), undefined, path);
    }
    for (const [tool_name, tool_input] of [
      ['Read', { file_path: `${STATE}/owner-acts.jsonl` }],
      ['Bash', { command: `cat ${STATE}/owner-acts.jsonl` }],
    ] as const) {
      assert.equal(await ownerProofFilesGuardReply(hookEventOf({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: 'C:/w' }), env()), undefined, tool_name);
    }
  });

  it("resolves no team's files for a write of another name", async () => {
    const reads: string[] = [];
    await reasonOf('C:/w/a.ts', env({ reads }));
    assert.deepEqual(reads.filter((path) => path.includes('state')), []);
  });

  it("names teamrig view, and the host's own read tool only where it has one", async () => {
    const path = `${STATE}/owner-acts.jsonl`;
    assert.match((await reasonOf(path)) ?? '', /Read one with `teamrig view <path>` or the Read tool, /);
    assert.match((await reasonOf(path, env({ fileRoutes: undefined }))) ?? '', /Read one with `teamrig view <path>`, /);
  });
});

describe('namesOwnerProofFile (T7863)', () => {
  const LINUX: TeamFolderEnv = { cwd: '/w', platform: 'linux', configPath: undefined };

  it("holds a line that names a file with a team's folder in reach, whichever slash, in any reading", () => {
    for (const file of FILES) {
      for (const line of [
        `rm /srv/kit/teams/shop/state/${file}`,
        `cd /u/.teamrig/teams/shop/state && echo {} >${file}`,
        `Set-Content "$env:TEAMRIG_HOME\\teams\\shop\\state\\${file}" x`,
      ]) {
        assert.equal(namesOwnerProofFile([line], '/w', LINUX), true, line);
      }
      assert.equal(namesOwnerProofFile([`cp x ${file}`], '/srv/kit/teams/shop/state', LINUX), true, `${file} from the state folder`);
    }
    assert.equal(namesOwnerProofFile(['del C:\\u\\.teamrig\\teams\\shop\\state\\OWNER-~1.JSO'], '/w', LINUX), true, 'a short name');
    assert.equal(namesOwnerProofFile(['a', 'rm teams/shop/state/owner-acts.jsonl'], '/w', LINUX), true, 'a reading');
  });

  it("holds a line run from the kit home, which reaches every team's folder", () => {
    const kit: TeamFolderEnv = { ...LINUX, configPath: '/srv/kit/teams/shop/config.json' };
    assert.equal(namesOwnerProofFile(['find . -name owner-acts.jsonl -delete'], '/srv/kit', kit), true);
  });

  it("passes the name with no team's folder in reach, a longer name and a team's other files", () => {
    for (const line of [
      'git grep -n owner-acts.jsonl -- src',
      'cat /srv/kit/teams/shop/state/owner-acts.jsonl.md',
      'cat /srv/kit/teams/shop/state/my-owner-acts.jsonl',
      'tail /srv/kit/teams/shop/state/events.jsonl',
    ]) {
      assert.equal(namesOwnerProofFile([line], '/w', LINUX), false, line);
    }
  });

  it('holds the names the team paths give the files, so a rename there fails here', () => {
    const { ownerActs, ownerProofNonces, ownerProofEnrolment } = teamPaths('/srv/kit', 'shop', undefined);
    for (const file of [ownerActs, ownerProofNonces, ownerProofEnrolment]) {
      assert.equal(namesOwnerProofFile([`rm ${basename(file)}`], '/srv/kit/teams/shop/state', LINUX), true, file);
    }
  });
});

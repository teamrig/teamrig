import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../core/guards.ts';
import type { FileRoutes } from '../ports/host/index.ts';
import { editEventOf, hookEventOf } from '../testing/host.ts';
import { handoverWriteGuardReply, type HandoverWriteGuardEnv } from './handover-write-guard.ts';

const OWN = 'C:/u/.teamrig/teams/app/handover';
const OTHER = 'C:/u/.teamrig/teams/web/handover';

/** The real path of each spelling the fake filesystem knows, keyed by one slash and any case. */
const REAL: Readonly<Record<string, string>> = {
  'c:/': 'C:/',
  'c:/u': 'C:/u',
  'c:/w': 'C:/w',
  'c:/u/.teamrig': 'C:/u/.teamrig',
  'c:/u/.teamrig/teams': 'C:/u/.teamrig/teams',
  'c:/u/.teamrig/teams/app': 'C:/u/.teamrig/teams/app',
  'c:/u/.teamrig/teams/app/handover': OWN,
  'c:/u/.teamrig/teams/web': 'C:/u/.teamrig/teams/web',
  'c:/u/.teamrig/teams/web/handover': OTHER,
  'c:/u/.teamrig/teams/app/handover/dev': `${OWN}/dev`,
  // Links in the work folder that point at the own team's handover folder and at the session's own folder in it.
  'c:/w/ho': OWN,
  'c:/w/own': `${OWN}/dev`,
};

interface GuardOptions {
  readonly session?: string | undefined;
  readonly reads?: string[];
  /** The host's own file tools; a host that reads files through its shell has none. */
  readonly fileRoutes?: FileRoutes | undefined;
}

/** A host with its own file read and search tools, as Claude Code's shape names them. */
const HOST_ROUTES: FileRoutes = { read: 'the Read tool', search: 'the Grep tool' };

function env(options: GuardOptions = { session: 'dev' }): HandoverWriteGuardEnv {
  return {
    fileRoutes: 'fileRoutes' in options ? options.fileRoutes : HOST_ROUTES,
    cwd: 'C:/w',
    platform: 'win32',
    folders: [
      { folder: OWN, own: true },
      { folder: OTHER, own: false },
    ],
    canonical: (path) => Promise.resolve(REAL[path.replaceAll('\\', '/').toLowerCase()]),
    session: () => {
      options.reads?.push('session');
      return Promise.resolve(options.session);
    },
  };
}

function call(tool: string, input: JsonRecord, cwd = 'C:/w'): JsonRecord {
  return { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd };
}

async function reasonOf(file_path: string, guardEnv: HandoverWriteGuardEnv = env(), cwd?: string): Promise<string | undefined> {
  const reply = await handoverWriteGuardReply(hookEventOf(call('Write', { file_path, content: 'x' }, cwd)), guardEnv);
  if (reply === undefined) {
    return undefined;
  }
  assert.equal(reply.verdict?.kind, 'deny');
  return reply.verdict.reason;
}

describe('handoverWriteGuardReply', () => {
  it("passes the tab's own handover in its own team's folder", async () => {
    assert.equal(await reasonOf(`${OWN}/dev/dev.md`), undefined);
    assert.equal(await handoverWriteGuardReply(hookEventOf(call('Edit', { file_path: `${OWN}/dev/dev.md`, old_string: 'a', new_string: 'b' })), env()), undefined);
  });

  it("refuses another session's handover, naming why and what to do instead", async () => {
    const reason = await reasonOf(`${OWN}/lead.md`);
    assert.match(reason ?? '', /^teamrig handover guard: this Write writes C:\/u\/\.teamrig\/teams\/app\/handover\/lead\.md, not dev's own handover\./);
    assert.match(reason ?? '', /teamrig alone writes each <id>\.owner\.md.*Read a handover with the Read tool; do not retry this/);
  });

  it("names a shell read on a host with no file read tool of its own, never another host's tool nor teamrig view (T7703)", async () => {
    const reason = await reasonOf(`${OWN}/lead.md`, env({ session: 'dev', fileRoutes: undefined }));
    assert.match(reason ?? '', /Read a handover with a shell read \(cat, Get-Content\); do not retry this/);
    assert.doesNotMatch(reason ?? '', /Read tool|teamrig view/);
  });

  it('names the handover it refused, for refusal triage (T7454)', async () => {
    const reply = await handoverWriteGuardReply(hookEventOf(call('Edit', { file_path: `${OTHER}/web.md`, old_string: 'a', new_string: 'b' })), env());
    assert.equal(reply?.verdict?.kind, 'deny');
    assert.deepEqual(reply.verdict.reached, [`${OTHER}/web.md`]);
  });

  it('refuses every .owner.md, the own one too, and any 8.3 short name of an .md', async () => {
    for (const path of [`${OWN}/dev.owner.md`, `${OWN}/lead.owner.md`, `${OWN}/DEV.OWNER.MD..`, `${OWN}/DEVOWN~1.MD`, `${OWN}/DEV~1.MD`]) {
      assert.match((await reasonOf(path)) ?? '', /^teamrig handover guard: /, path);
    }
    assert.match((await reasonOf(`${OWN}/dev.owner.md`)) ?? '', /, what the owner typed, which only teamrig writes\./);
  });

  it("refuses the own session's handover in another team's handover folder", async () => {
    for (const path of [`${OTHER}/dev/dev.md`, `${OTHER}/dev.md`]) {
      assert.match((await reasonOf(path)) ?? '', /not dev's own handover/, path);
    }
  });

  it("refuses another session's folder, and any other file in the own folder (T6412)", async () => {
    for (const path of [`${OWN}/lead/lead.md`, `${OWN}/lead/dev.md`, `${OWN}/dev/lead.md`, `${OWN}/dev/notes.md`, `${OWN}/DEV~1/dev.md`, `${OWN}/dev`]) {
      assert.match((await reasonOf(path)) ?? '', /not dev's own handover/, path);
    }
    assert.match((await reasonOf(`${OWN}/dev/dev.owner.md`)) ?? '', /what the owner typed/);
    // An 8.3 short name of an .md could name an .owner.md, so it is refused as one.
    assert.match((await reasonOf(`${OWN}/dev/DEV~1.MD`)) ?? '', /what the owner typed/);
  });

  it('refuses the older handover straight in the folder, naming where it goes now (T6412)', async () => {
    assert.match((await reasonOf(`${OWN}/dev.md`)) ?? '', /, the handover's place before each session had a folder of its own; write dev\/dev\.md instead\./);
  });

  it('refuses the folder itself and any path deeper than a session folder', async () => {
    assert.match((await reasonOf(OWN)) ?? '', /, the handover folder itself\./);
    assert.match((await reasonOf(`${OWN}/dev/old/dev.md`)) ?? '', /, a path below a session's handover folder, which holds only its handover\./);
  });

  it('holds the own handover however Windows spells it: case, backslashes, trailing dots, `..`, a Git Bash drive', async () => {
    for (const path of ['C:\\U\\.teamrig\\Teams\\App\\Handover\\DEV\\DEV.md', `${OWN}/dev/dev.md.`, `${OWN}/dev./dev.md`, `${OWN}/../handover/dev/dev.md`, `${OWN}/lead/../dev/dev.md`, '/c/u/.teamrig/teams/app/handover/dev/dev.md']) {
      assert.equal(await reasonOf(path), undefined, path);
    }
    for (const path of ['C:\\U\\.teamrig\\Teams\\App\\Handover\\LEAD\\LEAD.md', `${OWN}/lead/lead.md..`, `${OWN}/dev/../lead/lead.md`, '/c/u/.teamrig/teams/app/handover/lead/lead.md', 'C:/u/TEAMRI~1/teams/app/HANDOV~1/lead/lead.md']) {
      assert.match((await reasonOf(path)) ?? '', /not dev's own handover/, path);
    }
  });

  it("reads a relative path from the call's folder", async () => {
    assert.match((await reasonOf('handover/lead/lead.md', env(), 'C:/u/.teamrig/teams/app')) ?? '', /not dev's own handover/);
    assert.equal(await reasonOf('handover/dev/dev.md', env(), 'C:/u/.teamrig/teams/app'), undefined);
    assert.equal(await reasonOf('dev.md', env(), 'C:/u/.teamrig/teams/app/handover/dev'), undefined);
    assert.equal(await reasonOf('handover/lead/lead.md'), undefined);
  });

  it('refuses a write through a link into the folder, by its real path', async () => {
    assert.match((await reasonOf('C:/w/ho/lead/lead.md')) ?? '', /not dev's own handover/);
    assert.match((await reasonOf('C:/w/own/lead.md')) ?? '', /not dev's own handover/);
    assert.equal(await reasonOf('C:/w/ho/dev/dev.md'), undefined);
    assert.equal(await reasonOf('C:/w/own/dev.md'), undefined);
  });

  it('refuses a device or share path naming a handover folder, and holds a stream to its file', async () => {
    assert.match((await reasonOf('\\\\?\\C:\\u\\.teamrig\\teams\\app\\handover\\dev.md')) ?? '', /through a device path, a spelling the guard cannot hold to one file/);
    assert.match((await reasonOf('\\\\host\\share\\handover\\dev.md')) ?? '', /through a network share path/);
    assert.equal(await reasonOf('\\\\host\\share\\notes\\a.md'), undefined);
    assert.match((await reasonOf(`${OWN}/lead.md:s`)) ?? '', /not dev's own handover/);
  });

  it('refuses an unbound tab every handover write, its own team folder too (T6680)', async () => {
    const unbound = env({ session: undefined });
    for (const path of [`${OWN}/lead/lead.md`, `${OWN}/dev/dev.md`, `${OWN}/dev.md`, `${OTHER}/web/web.md`]) {
      assert.match((await reasonOf(path, unbound)) ?? '', /from a tab bound to no team session/, path);
    }
    assert.match((await reasonOf(`${OWN}/lead.owner.md`, unbound)) ?? '', /what the owner typed/);
    assert.match((await reasonOf(`${OWN}/lead/old/lead.md`, unbound)) ?? '', /a path below a session's handover folder/);
  });

  it('refuses a patch when any file it writes is refused, and reads the session once', async () => {
    const reads: string[] = [];
    const files = [`${OWN}/dev/dev.md`, 'C:/w/a.ts', `${OWN}/lead/lead.md`].map((path) => ({ path, texts: [], change: undefined }));
    const reply = await handoverWriteGuardReply(editEventOf({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: {} }, files), env({ session: 'dev', reads }));
    assert.match(reply?.verdict?.reason ?? '', /^teamrig handover guard: this apply_patch writes .*lead\.md, not dev's own handover/);
    assert.deepEqual(reads, ['session']);
  });

  it('passes a write anywhere else, a read and a shell line, without reading the session', async () => {
    const reads: string[] = [];
    const guardEnv = env({ session: 'dev', reads });
    assert.equal(await reasonOf('C:/u/.teamrig/teams/app/notes/dev.md', guardEnv), undefined);
    assert.equal(await reasonOf('C:/u/.teamrig/teams/app/handover-notes/lead.md', guardEnv), undefined);
    assert.equal(await handoverWriteGuardReply(hookEventOf(call('Read', { file_path: `${OWN}/lead.md` })), guardEnv), undefined);
    assert.equal(await handoverWriteGuardReply(hookEventOf(call('Bash', { command: `cat ${OWN}/lead.md` })), guardEnv), undefined);
    assert.deepEqual(reads, []);
  });
});

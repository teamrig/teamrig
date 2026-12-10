import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryTranscripts } from '../../../testing/memory-transcripts.ts';
import { claudePlaceOf, claudeProjectSlug, discoverTranscripts, findTranscript, lastWriteOf, newestProjectTranscript, projectTranscriptPath } from './transcript-layout.ts';

const ROOT = join('/', 'u', '.claude', 'projects');
const A = '0123abcd-0000-4000-8000-00000000000a';
const B = '0123abcd-0000-4000-8000-00000000000b';
const C = '0123abcd-0000-4000-8000-00000000000c';
const SINCE = Date.parse('2026-10-14T00:00:00Z');
const TODAY = SINCE + 3_600_000;
const YESTERDAY = SINCE - 3_600_000;

describe('projectTranscriptPath', () => {
  it("is the session's own transcript in the project's folder", () => {
    assert.equal(projectTranscriptPath(ROOT, '/srv/my.app', A), join(ROOT, '-srv-my-app', `${A}.jsonl`));
  });
});

describe('claudeProjectSlug', () => {
  it('names a project folder as Claude Code does: every character but a letter or digit becomes -', () => {
    assert.equal(claudeProjectSlug(String.raw`D:\work\shop-app`), 'D--work-shop-app');
    assert.equal(claudeProjectSlug('/srv/my.app'), '-srv-my-app');
  });
});

describe('claudePlaceOf', () => {
  it("folds a worktree's folder into its repository's, Claude Code's own worktrees and .worktrees alike", () => {
    assert.equal(claudePlaceOf('-srv-shop--claude-worktrees-fix-login', undefined), '-srv-shop');
    assert.equal(claudePlaceOf('-srv-shop--worktrees-feat-cart', undefined), '-srv-shop');
    assert.equal(claudePlaceOf(claudeProjectSlug(String.raw`D:\work\shop\.worktrees\x`), undefined), 'D--work-shop');
  });

  it("leaves a folder that only looks like a worktree's as it is", () => {
    assert.equal(claudePlaceOf('-srv-my-worktrees-app', undefined), '-srv-my-worktrees-app');
    assert.equal(claudePlaceOf('-srv-claude-worktrees', undefined), '-srv-claude-worktrees');
  });

  it('shows the home folder as ~, and a folder under it from ~, never another account whose name starts the same', () => {
    const home = join('/', 'people', 'u');
    assert.equal(claudePlaceOf('-people-u', home), '~');
    assert.equal(claudePlaceOf('-people-u-dev-shop--claude-worktrees-x', home), '~-dev-shop');
    assert.equal(claudePlaceOf('-people-u--teamrig-team', home), '~--teamrig-team');
    assert.equal(claudePlaceOf('-people-user2-shop', home), '-people-user2-shop');
    assert.equal(claudePlaceOf('D--people-u-shop', String.raw`D:\people\u`), '~-shop');
  });

  it("matches a Windows home without case, a drive's letter or a folder's, but a POSIX home with it", () => {
    assert.equal(claudePlaceOf('c--people-u', String.raw`C:\people\u`), '~');
    assert.equal(claudePlaceOf('c--PEOPLE-U-dev-shop', String.raw`C:\people\u`), '~-dev-shop');
    assert.equal(claudePlaceOf('-people-U', join('/', 'people', 'u')), '-people-U');
  });
});

describe('discoverTranscripts', () => {
  it('finds each session written since the start, with its subagents, across projects', async () => {
    const transcripts = new MemoryTranscripts();
    transcripts.set(join(ROOT, 'p1', `${A}.jsonl`), 'a', TODAY);
    transcripts.set(join(ROOT, 'p1', A, 'subagents', 'agent-2.jsonl'), 's', TODAY);
    transcripts.set(join(ROOT, 'p1', A, 'subagents', 'agent-1.jsonl'), 's', TODAY);
    transcripts.set(join(ROOT, 'p1', A, 'subagents', 'agent-0.jsonl'), 'old', YESTERDAY);
    transcripts.set(join(ROOT, 'p2', `${A}.jsonl`), 'a again', TODAY);
    transcripts.set(join(ROOT, 'p1', `${B}.jsonl`), 'b', YESTERDAY);
    transcripts.set(join(ROOT, 'p2', C, 'subagents', 'agent-9.jsonl'), 'c', TODAY);
    transcripts.set(join(ROOT, 'p2', C, 'tool-results', 'x.txt'), 'c', TODAY);
    transcripts.set(join(ROOT, 'p2', 'notes.jsonl'), 'not a session', TODAY);
    transcripts.set(join(ROOT, 'p2', 'memory', 'x.md'), 'not a session', TODAY);
    transcripts.set(join(ROOT, 'stray.jsonl'), 'outside a project', TODAY);

    assert.deepEqual(await discoverTranscripts(transcripts, ROOT, SINCE), [
      {
        hostSession: A,
        main: [join(ROOT, 'p1', `${A}.jsonl`), join(ROOT, 'p2', `${A}.jsonl`)],
        subagents: [join(ROOT, 'p1', A, 'subagents', 'agent-1.jsonl'), join(ROOT, 'p1', A, 'subagents', 'agent-2.jsonl')],
        place: 'p1',
      },
      { hostSession: C, main: [], subagents: [join(ROOT, 'p2', C, 'subagents', 'agent-9.jsonl')], place: 'p2' },
    ]);
  });

  it("places a session by its own transcript's folder before a folder only its helpers wrote in, the home folder as ~ (#3070)", async () => {
    const transcripts = new MemoryTranscripts();
    transcripts.set(join(ROOT, '-a-helpers-only', A, 'subagents', 'agent-1.jsonl'), 's', TODAY);
    transcripts.set(join(ROOT, '-people-u-shop', `${A}.jsonl`), 'a', TODAY);
    const [found] = await discoverTranscripts(transcripts, ROOT, SINCE, join('/', 'people', 'u'));
    assert.equal(found?.place, '~-shop');
  });

  it('finds nothing in a missing folder', async () => {
    assert.deepEqual(await discoverTranscripts(new MemoryTranscripts(), ROOT, SINCE), []);
  });

  it('finds nothing on a host whose transcripts folder teamrig does not know, whatever a Claude Code folder holds', async () => {
    const transcripts = new MemoryTranscripts();
    transcripts.set(join(ROOT, 'p1', `${A}.jsonl`), 'a', TODAY);
    assert.deepEqual(await discoverTranscripts(transcripts, undefined, SINCE), []);
  });
});


describe('findTranscript', () => {
  const transcripts = new MemoryTranscripts();
  transcripts.set(join(ROOT, '-srv-app', `${A}.jsonl`), '{}\n', YESTERDAY);
  transcripts.set(join(ROOT, 'p1', `${A}.jsonl`), '{}\n', TODAY);
  transcripts.set(join(ROOT, 'p1', `${B}.jsonl`), '{}\n', YESTERDAY);
  transcripts.set(join(ROOT, 'p2', `${B}.jsonl`), '{}\n', TODAY);
  transcripts.set(join(ROOT, 'p3', C, 'subagents', 'agent-1.jsonl'), '{}\n', TODAY);

  it("takes the session's transcript in its project's folder, even when another folder has a newer one", async () => {
    assert.equal(await findTranscript(transcripts, ROOT, '/srv/app', A), join(ROOT, '-srv-app', `${A}.jsonl`));
  });

  it('takes the newest of the session in any folder when its project has none, or the project is unknown', async () => {
    assert.equal(await findTranscript(transcripts, ROOT, '/srv/app', B), join(ROOT, 'p2', `${B}.jsonl`));
    assert.equal(await findTranscript(transcripts, ROOT, undefined, A), join(ROOT, 'p1', `${A}.jsonl`));
  });

  it("is undefined for a session with no transcript of its own, a subagent's left out", async () => {
    assert.equal(await findTranscript(transcripts, ROOT, '/srv/app', C), undefined);
    assert.equal(await findTranscript(new MemoryTranscripts(), ROOT, undefined, A), undefined);
  });

  it('is undefined on a host whose transcripts folder teamrig does not know, whatever a Claude Code folder holds', async () => {
    assert.equal(await findTranscript(transcripts, undefined, '/srv/app', A), undefined);
    assert.equal(await findTranscript(transcripts, undefined, undefined, B), undefined);
  });
});

describe('newestProjectTranscript', () => {
  it("takes the project's newest session transcript, leaving out subagents, other files and other projects", async () => {
    const transcripts = new MemoryTranscripts();
    transcripts.set(join(ROOT, '-srv-app', `${A}.jsonl`), '{}\n', YESTERDAY);
    transcripts.set(join(ROOT, '-srv-app', `${B}.jsonl`), '{}\n', SINCE);
    transcripts.set(join(ROOT, '-srv-app', B, 'subagents', 'agent-1.jsonl'), '{}\n', TODAY);
    transcripts.set(join(ROOT, '-srv-app', 'notes.jsonl'), '{}\n', TODAY);
    transcripts.set(join(ROOT, '-srv-other', `${C}.jsonl`), '{}\n', TODAY);
    assert.equal(await newestProjectTranscript(transcripts, ROOT, '/srv/app'), join(ROOT, '-srv-app', `${B}.jsonl`));
  });

  it('is undefined for a project with no session transcript', async () => {
    const transcripts = new MemoryTranscripts({ [join(ROOT, '-srv-other', `${C}.jsonl`)]: '{}\n' });
    assert.equal(await newestProjectTranscript(transcripts, ROOT, '/srv/app'), undefined);
  });
});

describe('lastWriteOf', () => {
  const transcripts = new MemoryTranscripts();
  transcripts.set(join(ROOT, 'p1', `${A}.jsonl`), '{}\n', YESTERDAY);
  transcripts.set(join(ROOT, 'p2', `${A}.jsonl`), '{}\n', TODAY);
  transcripts.set(join(ROOT, 'p2', `${B}.jsonl`), '{}\n', SINCE);
  transcripts.set(join(ROOT, 'p2', B, 'subagents', 'agent-1.jsonl'), '{}\n', TODAY + 1);

  it("takes the newest of the sessions' own transcripts across project folders", async () => {
    assert.equal(await lastWriteOf(transcripts, ROOT, [A]), TODAY);
    assert.equal(await lastWriteOf(transcripts, ROOT, [B, A]), TODAY);
  });

  it("leaves out a session's subagents, whose work does not keep the session's own context warm", async () => {
    assert.equal(await lastWriteOf(transcripts, ROOT, [B]), SINCE);
  });

  it('is undefined for sessions with no transcript', async () => {
    assert.equal(await lastWriteOf(transcripts, ROOT, [C]), undefined);
    assert.equal(await lastWriteOf(transcripts, ROOT, []), undefined);
    assert.equal(await lastWriteOf(new MemoryTranscripts(), ROOT, [A]), undefined);
  });

  it('is undefined on a host whose transcripts folder teamrig does not know, whatever a Claude Code folder holds', async () => {
    assert.equal(await lastWriteOf(transcripts, undefined, [A, B]), undefined);
  });
});

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { formatTakenAsks, formatWakePrompt, parseTakenAsks, parseWakePrompt, WakePrompts, type SentWakePrompt, type WakePrompt } from './prompts.ts';

const FOLDER = join('team', 'state', 'wake');
const ASKS_FILE = join(FOLDER, 'alpha.asks.json');
/** The asks a wake took, as their files' texts. */
const TOOK: readonly string[] = ['{"v":1}\n', '{"v":3}\n'];
const WOKE: SentWakePrompt = { tab: 'tab-1', text: 'New work was handed to you while this tab was idle: T2.' };

describe('WakePrompts', () => {
  it("keeps each session's last wake in its own file beside its wake state, the later wake in place of the earlier", async () => {
    const files = new MemoryFiles();
    const prompts = new WakePrompts(files, FOLDER);
    assert.equal(await prompts.read('alpha'), undefined);
    await prompts.remember('alpha', { tab: 'tab-1', text: 'first' });
    await prompts.remember('alpha', WOKE);
    await prompts.remember('bravo', { tab: 'tab-2', text: 'other' });
    assert.deepEqual(await prompts.read('alpha'), WOKE);
    assert.deepEqual(parseWakePrompt(files.get(join(FOLDER, 'alpha.prompt.json')) ?? ''), WOKE);
    assert.deepEqual(await prompts.read('bravo'), { tab: 'tab-2', text: 'other' });
  });

  it('takes the wake once, for its own tab and its exact text, outer white space aside', async () => {
    const files = new MemoryFiles();
    const prompts = new WakePrompts(files, FOLDER);
    await prompts.remember('alpha', WOKE);
    assert.equal(await prompts.take('alpha', { tab: 'tab-2', text: WOKE.text }), undefined, 'another tab of the session');
    assert.equal(await prompts.take('alpha', { tab: 'tab-1', text: 'New work was handed to you: T2.' }), undefined, 'other words');
    assert.equal(await prompts.take('bravo', WOKE), undefined, 'another session');
    assert.deepEqual(await prompts.read('alpha'), WOKE, 'kept while no prompt matched');
    assert.deepEqual(await prompts.take('alpha', { tab: 'tab-1', text: `${WOKE.text}\n` }), WOKE);
    assert.equal(await prompts.read('alpha'), undefined);
    assert.equal(await prompts.take('alpha', WOKE), undefined, 'the same text typed again is the person’s');
  });

  it("takes a first prompt kept with no tab from any tab, once, and keeps it through another tab's dropped wake", async () => {
    const files = new MemoryFiles();
    const prompts = new WakePrompts(files, FOLDER);
    const first: WakePrompt = { text: 'Read your handover first.' };
    await prompts.remember('alpha', first);
    assert.equal(formatWakePrompt(first), `${JSON.stringify({ v: 1, text: first.text })}\n`);
    assert.deepEqual(await prompts.read('alpha'), first);
    await prompts.forget('alpha', 'tab-9');
    assert.equal(await prompts.take('alpha', { tab: 'tab-9', text: 'Something else' }), undefined, 'other words');
    assert.deepEqual(await prompts.take('alpha', { tab: 'tab-9', text: first.text }), first);
    assert.equal(await prompts.take('alpha', { tab: 'tab-9', text: first.text }), undefined, 'typed again it is the person’s');
  });

  it('keeps and hands back the restart a wake was sent through, written only when there is one (#2996)', async () => {
    const files = new MemoryFiles();
    const prompts = new WakePrompts(files, FOLDER);
    const through: WakePrompt = { ...WOKE, throughRestart: '2030-01-08T09:57:00.000Z' };
    assert.equal(formatWakePrompt(through), `${JSON.stringify({ v: 1, ...WOKE, throughRestart: through.throughRestart })}\n`);
    await prompts.remember('alpha', through);
    assert.deepEqual(await prompts.read('alpha'), through);
    assert.deepEqual(await prompts.take('alpha', WOKE), through);
    assert.equal(await prompts.take('alpha', WOKE), undefined, 'once');
  });

  it('forgets a dropped wake of its own tab only, handing back the asks it took once, whether or not a prompt took its text', async () => {
    for (const taken of [false, true]) {
      const files = new MemoryFiles();
      const prompts = new WakePrompts(files, FOLDER);
      await prompts.remember('alpha', WOKE, TOOK);
      assert.equal(files.get(ASKS_FILE), `${JSON.stringify({ v: 1, tab: WOKE.tab, asks: TOOK })}\n`);
      if (taken) {
        assert.deepEqual(await prompts.take('alpha', WOKE), WOKE);
      }
      assert.deepEqual(await prompts.forget('alpha', 'tab-2'), []);
      assert.deepEqual(await prompts.read('alpha'), taken ? undefined : WOKE, 'another tab forgets nothing');
      assert.deepEqual(await prompts.forget('alpha', 'tab-1'), TOOK, `taken: ${taken}`);
      assert.equal(await prompts.read('alpha'), undefined);
      assert.deepEqual(await prompts.forget('alpha', 'tab-1'), [], 'once');
    }
  });

  it("keeps no asks of an earlier wake once a later one took none, nor any for a prompt with no tab", async () => {
    for (const later of [WOKE, { text: WOKE.text }]) {
      const files = new MemoryFiles();
      const prompts = new WakePrompts(files, FOLDER);
      await prompts.remember('alpha', WOKE, TOOK);
      await prompts.remember('alpha', later, later === WOKE ? [] : TOOK);
      assert.equal(files.get(ASKS_FILE), undefined);
      assert.deepEqual(await prompts.forget('alpha', 'tab-1'), []);
    }
  });

  it('reads a damaged asks file, or one of another format, as none', async () => {
    const files = new MemoryFiles();
    const prompts = new WakePrompts(files, FOLDER);
    const damaged = ['{not json', JSON.stringify({ v: 2, tab: 'tab-1', asks: TOOK }), JSON.stringify({ v: 1, asks: TOOK }), JSON.stringify({ v: 1, tab: 'tab-1', asks: 'x' }), JSON.stringify({ v: 1, tab: 'tab-1', asks: [7] })];
    for (const text of damaged) {
      assert.equal(parseTakenAsks(text), undefined, text);
      await files.write(ASKS_FILE, text);
      assert.deepEqual(await prompts.forget('alpha', 'tab-1'), [], text);
    }
    assert.deepEqual(parseTakenAsks(formatTakenAsks({ tab: 'tab-1', asks: TOOK })), { tab: 'tab-1', asks: TOOK });
  });

  it('reads a damaged file or one of another format as no wake, which takes no prompt', async () => {
    const files = new MemoryFiles();
    const prompts = new WakePrompts(files, FOLDER);
    const path = join(FOLDER, 'alpha.prompt.json');
    for (const text of ['{not json', JSON.stringify({ v: 2, tab: 'tab-1', text: WOKE.text }), JSON.stringify({ v: 1, tab: 'tab-1' }), JSON.stringify({ v: 1 })]) {
      await files.write(path, text);
      assert.equal(await prompts.read('alpha'), undefined, text);
      assert.equal(await prompts.take('alpha', WOKE), undefined, text);
    }
    assert.equal(formatWakePrompt(WOKE), `${JSON.stringify({ v: 1, ...WOKE })}\n`);
  });
});

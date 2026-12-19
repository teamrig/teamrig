import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadShippedHosts, type HostSource } from '../composition/host-ports.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { bareHost } from '../testing/bare-host.ts';
import { SHIPPED_HOST } from '../testing/host.ts';
import { quietWorld } from '../testing/quiet-world.ts';
import type { Output } from './runtime.ts';
import { askWord, askYes, mayAskYes, WORD_TRIES } from './terminal-yes.ts';

const bare: HostSource = () => bareHost();

function asking(interactive: boolean, env: Readonly<Record<string, string | undefined>>, host: HostSource = SHIPPED_HOST): boolean {
  const { shippedHosts } = quietWorld();
  return mayAskYes({ interactive, host, shippedHosts, env, platform: 'linux' });
}

/** Asks the question with `stdin` typed, returning the answer and the lines printed. */
async function answer(stdin: string): Promise<{ readonly yes: boolean; readonly printed: readonly string[] }> {
  const printed: string[] = [];
  const out: Output = { stdout: (line) => printed.push(line), stderr: (line) => printed.push(line) };
  const yes = await askYes({ out, readLine: quietWorld('dev', stdin).readLine }, 'Install teamrig?');
  return { yes, printed };
}

describe('mayAskYes', () => {
  it("asks in the person's own terminal on a host that tells their run from an agent's", () => {
    assert.equal(asking(true, {}), true);
  });

  it("never asks in an agent's run, a run off a terminal, or on a host that cannot tell the two apart", () => {
    assert.equal(asking(true, { CLAUDECODE: '1' }), false);
    assert.equal(asking(false, {}), false);
    assert.equal(asking(true, {}, bare), false);
  });

  it("never asks under the agent's mark of any AI CLI teamrig ships, each on its own (T7051 G1)", async () => {
    const shippedHosts = await loadShippedHosts(hostDeps().run);
    for (const [id, shipped] of Object.entries(shippedHosts)) {
      assert.ok(shipped.sessionVariables.marks.length > 0, `${id} names a mark of its agent's runs`);
      for (const mark of shipped.sessionVariables.marks) {
        assert.equal(mayAskYes({ interactive: true, host: SHIPPED_HOST, shippedHosts, env: { [mark]: '1' }, platform: 'linux' }), false, `${id} ${mark}`);
      }
    }
  });
});

describe('askYes', () => {
  it('prints the question with its default and takes y or yes, any case or spacing, as a yes', async () => {
    for (const typed of ['y', 'yes', ' Y ', 'YES\r']) {
      const { yes, printed } = await answer(typed);
      assert.equal(yes, true, typed);
      assert.deepEqual(printed, ['Install teamrig? [y/N]']);
    }
  });

  it("takes an empty line, any other word or the input's end as a no", async () => {
    for (const typed of ['', 'n', 'no', 'yep', 'y es']) {
      assert.equal((await answer(typed)).yes, false, JSON.stringify(typed));
    }
  });
});

/** Asks for a channel with `stdin` typed, returning the word and the lines printed. */
async function word(stdin: string): Promise<{ readonly word: string | undefined; readonly printed: readonly string[] }> {
  const printed: string[] = [];
  const out: Output = { stdout: (line) => printed.push(line), stderr: (line) => printed.push(line) };
  const chosen = await askWord({ out, readLine: quietWorld('dev', stdin).readLine }, 'Channel?', ['stable', 'preview']);
  return { word: chosen, printed };
}

describe('askWord', () => {
  it('takes a known word in any case or spacing, and an empty line as the first', async () => {
    assert.deepEqual(await word(' Preview \n'), { word: 'preview', printed: ['Channel? (stable/preview) [stable]'] });
    assert.equal((await word('\n')).word, 'stable');
  });

  it('asks again on an unknown word, and gives up after the last try', async () => {
    assert.deepEqual(await word('nightly\nstable\n'), {
      word: 'stable',
      printed: ['Channel? (stable/preview) [stable]', '"nightly" is not one of stable, preview', 'Channel? (stable/preview) [stable]'],
    });
    const given = await word(`${Array.from({ length: WORD_TRIES }, () => 'nightly').join('\n')}\nstable\n`);
    assert.equal(given.word, undefined);
    assert.equal(given.printed.length, WORD_TRIES * 2);
  });

  it("answers nothing at the input's end", async () => {
    assert.equal((await word('')).word, undefined);
  });
});

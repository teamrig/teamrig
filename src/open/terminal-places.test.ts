import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TERMINAL_LABELS } from '../cli/commands/open.ts';
import { readDeclarations } from '../composition/loader.ts';
import type { Env } from '../core/home.ts';
import { isTerminalDeclaration, PLATFORMS, type TerminalDeclaration } from '../plugin-api/index.ts';
import { terminalDeclarationData } from '../testing/manifests.ts';
import { autoOrder, besideTerminal, paneLabelOf } from './terminal-places.ts';
import { autoTerminals, splittableTerminal, tabbingTerminal } from './terminals.ts';

async function builtIn(): Promise<readonly TerminalDeclaration[]> {
  const { terminals } = await readDeclarations();
  return terminals.flatMap((load) => (load.kind === 'loaded' ? [load.value] : []));
}

function declared(id: string, place: Readonly<Record<string, unknown>>): TerminalDeclaration {
  const data = terminalDeclarationData({ id, place: { label: `${id} tab`, defaultOn: [], beside: 'none', ...place } });
  assert.ok(isTerminalDeclaration(data));
  return data;
}

/** Every mix of the variables the built-in terminals set in their panes, each unset, empty or set. */
const ENVS: readonly Env[] = ['', undefined, '1'].flatMap((tmux) =>
  ['', undefined, '1'].map((wt): Env => ({ ...(tmux === undefined ? {} : { TMUX: tmux }), ...(wt === undefined ? {} : { WT_SESSION: wt }) })),
);

describe('the terminals as their declarations place them', () => {
  it('load whole: every built-in terminal declares its place', async () => {
    const { terminals } = await readDeclarations();
    assert.deepEqual(
      terminals.filter((load) => load.kind === 'refused'),
      [],
    );
  });

  it('give auto the order the built-in list gave, on every platform and in every terminal', async () => {
    const declarations = await builtIn();
    for (const platform of PLATFORMS) {
      for (const env of ENVS) {
        assert.deepEqual(autoOrder(declarations, env, platform), autoTerminals(env, platform), `${platform} ${JSON.stringify(env)}`);
      }
    }
  });

  it('find the terminal to split or tab beside the run as the built-in checks did', async () => {
    const declarations = await builtIn();
    for (const env of ENVS) {
      const beside = besideTerminal(declarations, env);
      const split = beside?.beside === 'split' ? beside.id : undefined;
      const tab = beside?.beside === 'tab' ? beside.id : undefined;
      assert.equal(split, splittableTerminal(env), JSON.stringify(env));
      assert.equal(tab, tabbingTerminal(env), JSON.stringify(env));
    }
  });

  it('name a pane as the built-in labels did', async () => {
    const declarations = await builtIn();
    assert.deepEqual(Object.fromEntries(declarations.map((declaration) => [declaration.id, paneLabelOf(declarations, declaration.id)])), TERMINAL_LABELS);
    assert.equal(paneLabelOf(declarations, 'no-such-terminal'), undefined);
  });
});

/** A terminal built for plugin API 1.0.0, which declares no place. */
function placeless(): TerminalDeclaration {
  const data = terminalDeclarationData({ id: 'placeless', name: 'Placeless Term', place: undefined });
  assert.ok(isTerminalDeclaration(data));
  return data;
}

describe('a terminal that declares no place', () => {
  it('is never tried by auto, never the one beside the run, and a pane it opens reads as its name', () => {
    const declarations = [placeless(), declared('own', { defaultOn: ['linux'], inside: 'OWN', beside: 'tab' })];
    assert.deepEqual(autoOrder(declarations, { OWN: '1' }, 'linux'), ['own']);
    assert.deepEqual(besideTerminal(declarations, { OWN: '1' }), { id: 'own', beside: 'tab' });
    assert.equal(paneLabelOf(declarations, 'placeless'), 'Placeless Term');
  });
});

describe('autoOrder', () => {
  const inside = declared('inside', { inside: 'IN_IT', platforms: ['linux'], defaultOn: ['linux'] });
  const everywhere = declared('everywhere', { inside: 'EVERYWHERE' });
  const own = declared('own', { defaultOn: ['linux', 'darwin'] });

  it('tries a terminal the run is inside first, once, then the platform own ones in table order', () => {
    assert.deepEqual(autoOrder([own, inside, everywhere], { IN_IT: '1', EVERYWHERE: '1' }, 'linux'), ['inside', 'everywhere', 'own']);
  });

  it('skips a terminal the run is inside when it does not run on this platform', () => {
    assert.deepEqual(autoOrder([inside, own], { IN_IT: '1' }, 'darwin'), ['own']);
  });

  it('tries nothing on a platform no terminal is the own of', () => {
    assert.deepEqual(autoOrder([inside, own], {}, 'win32'), []);
  });
});

describe('besideTerminal', () => {
  const tab = declared('tabbed', { inside: 'TABBED', beside: 'tab' });
  const split = declared('split', { inside: 'SPLIT', beside: 'split' });
  const none = declared('none', { inside: 'NONE' });

  it('prefers a split of the run own pane over a tab, whatever the table order', () => {
    assert.deepEqual(besideTerminal([tab, split], { TABBED: '1', SPLIT: '1' }), { id: 'split', beside: 'split' });
  });

  it('opens a tab when the run is inside no terminal that splits', () => {
    assert.deepEqual(besideTerminal([none, tab, split], { NONE: '1', TABBED: '1' }), { id: 'tabbed', beside: 'tab' });
  });

  it('is undefined when the run is inside none that shows a pane beside it', () => {
    assert.equal(besideTerminal([none, tab], { NONE: '1' }), undefined);
    assert.equal(besideTerminal([tab], { TABBED: '' }), undefined);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readDeclarations } from '../composition/loader.ts';
import type { Env } from '../core/home.ts';
import { isTerminalDeclaration, PLATFORMS, type TerminalDeclaration } from '../plugin-api/index.ts';
import { terminalDeclarationData } from '../testing/manifests.ts';
import { autoOrder, besideTerminal, insideVariables, paneLabel, windowClassAmong, type BesideTerminal } from './terminal-places.ts';

/** Whether a pane variable is set and not empty, as a terminal sets it in its panes. */
function set(value: string | undefined): boolean {
  return (value ?? '') !== '';
}

/**
 * The order `auto` tried before the declarations held it (T6335): tmux inside tmux, then the platform's own terminal,
 * the Unix desktop ones on every platform but Windows and macOS. On Windows a console window follows (T3272).
 */
function autoBefore(env: Env, platform: NodeJS.Platform): readonly string[] {
  const inTmux = set(env['TMUX']) ? ['tmux'] : [];
  switch (platform) {
    case 'win32':
      return [...inTmux, 'windows-terminal', 'windows-console'];
    case 'darwin':
      return [...inTmux, 'macos-terminal'];
    default:
      return [...inTmux, 'gnome-terminal', 'konsole', 'x-terminal-emulator'];
  }
}

/**
 * The terminal beside the run before the declarations held it: tmux splits its own pane (T5105), inside Windows
 * Terminal too; Windows Terminal opens a tab in its window, as its split is of the focused tab (T5831); else none.
 */
function besideBefore(env: Env): BesideTerminal | undefined {
  if (set(env['TMUX'])) {
    return { id: 'tmux', beside: 'split' };
  }
  return set(env['WT_SESSION']) ? { id: 'windows-terminal', beside: 'tab' } : undefined;
}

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
        assert.deepEqual(autoOrder(declarations, env, platform), autoBefore(env, platform), `${platform} ${JSON.stringify(env)}`);
      }
    }
  });

  it('find the terminal to split or tab beside the run as the built-in checks did', async () => {
    const declarations = await builtIn();
    for (const env of ENVS) {
      assert.deepEqual(besideTerminal(declarations, env), besideBefore(env), JSON.stringify(env));
    }
  });

  it('name a pane as the built-in labels did', async () => {
    const declarations = await builtIn();
    assert.deepEqual(Object.fromEntries(declarations.map((declaration) => [declaration.id, paneLabel(declaration)])), {
      tmux: 'tmux window',
      'windows-terminal': 'Windows Terminal tab',
      'windows-console': 'console window',
      'macos-terminal': 'Terminal window',
      iterm2: 'iTerm2 tab',
      'gnome-terminal': 'GNOME Terminal tab',
      konsole: 'Konsole tab',
      'x-terminal-emulator': 'terminal window',
      headless: 'headless session, no window',
    });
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
    assert.equal(paneLabel(placeless()), 'Placeless Term');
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

describe('windowClassAmong', () => {
  const plain = declared('plain', {});
  const classed = declared('classed', { windowClass: 'CLASSED_WINDOW' });
  const other = declared('other', { windowClass: 'OTHER_WINDOW' });

  it('takes the class of the first terminal tried that names one, in the order tried', () => {
    assert.equal(windowClassAmong([other, plain, classed], ['plain', 'classed', 'other']), 'CLASSED_WINDOW');
  });

  it('is undefined when no terminal tried names a class, or one tried has no declaration', () => {
    assert.equal(windowClassAmong([plain, classed], ['plain', 'missing']), undefined);
    assert.equal(windowClassAmong([classed], []), undefined);
    assert.equal(windowClassAmong([placeless()], ['placeless']), undefined);
  });

  it('finds the Windows Terminal window class among the built-in terminals, and no other', async () => {
    const declarations = await builtIn();
    assert.deepEqual(
      declarations.flatMap((declaration) => (declaration.place?.windowClass === undefined ? [] : [[declaration.id, declaration.place.windowClass]])),
      [['windows-terminal', 'CASCADIA_HOSTING_WINDOW_CLASS']],
    );
  });
});

describe('insideVariables', () => {
  it('names each variable a terminal sets in its panes once, in table order, and none for a terminal that declares none', () => {
    const tmux = declared('tmux-like', { inside: 'IN_MUX' });
    const twin = declared('twin', { inside: 'IN_MUX' });
    const tab = declared('tabbed', { inside: 'TABBED' });
    assert.deepEqual(insideVariables([tmux, declared('none', {}), placeless(), twin, tab]), ['IN_MUX', 'TABBED']);
    assert.deepEqual(insideVariables([]), []);
  });

  it('names what the built-in terminals set, tmux and Windows Terminal among them', async () => {
    const names = insideVariables(await builtIn());
    assert.ok(names.includes('TMUX') && names.includes('WT_SESSION'), names.join(' '));
  });
});

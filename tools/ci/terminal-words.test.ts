import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Declarations } from '../../src/composition/loader.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import type { TerminalPlace } from '../../src/plugin-api/index.ts';
import { isCoreFile } from './core-words.ts';
import { OWN_TERMINAL_FOLDERS, terminalWords } from './terminal-words.ts';

// A shipped terminal's manifest read through the loader, so the spec reaches into no adapter's folder.
const shippedManifest = (await readDeclarations()).terminals.flatMap((load) => (load.kind === 'loaded' ? [load.value] : []))[0];
assert.ok(shippedManifest, 'teamrig ships a terminal declaration');
const manifest = shippedManifest;

/** A loaded declaration with a shipped terminal's manifest and the id, name and place given. */
const terminal = (id: string, name: string, place: TerminalPlace): Declarations['terminals'][number] => ({ kind: 'loaded', id, value: { ...manifest, id, name, place } });
const declarations = (terminals: Declarations['terminals']): Declarations => ({ hosts: [], connectors: [], terminals });

describe('terminal-words', () => {
  it('reads the source files of src outside the terminal adapters, the fakes and the adapter table', () => {
    assert.equal(isCoreFile('src/open/terminals.ts', OWN_TERMINAL_FOLDERS), true);
    assert.equal(isCoreFile('src/adapters/terminals/tmux/port.ts', OWN_TERMINAL_FOLDERS), false);
    assert.equal(isCoreFile('src/testing/fake-terminal.ts', OWN_TERMINAL_FOLDERS), false);
    assert.equal(isCoreFile('src/composition/adapters.ts', OWN_TERMINAL_FOLDERS), false);
    assert.equal(isCoreFile('src/adapters/hosts/claude-code/paths.ts', OWN_TERMINAL_FOLDERS), true, 'a host is no terminal: it may not name one');
  });

  it("takes each terminal's id, name, inside variable and window class in lower case, a word holding another dropped", () => {
    const words = terminalWords(
      declarations([
        terminal('windows-terminal', 'Windows Terminal', { label: 'Windows Terminal tab', inside: 'WT_SESSION', defaultOn: ['win32'], beside: 'tab', windowClass: 'CASCADIA' }),
        terminal('tmux', 'tmux', { label: 'tmux window', inside: 'TMUX', defaultOn: [], beside: 'split' }),
        terminal('tmux-plus', 'Tmux Plus', { label: 'tmux plus window', defaultOn: [], beside: 'none' }),
      ]),
    );
    assert.deepEqual(words, ['windows-terminal', 'windows terminal', 'wt_session', 'cascadia', 'tmux']);
  });

  it('skips the headless declaration, whose words name a mode core uses for other things', () => {
    assert.deepEqual(terminalWords(declarations([terminal('headless', 'headless', { label: 'no window', defaultOn: [], beside: 'none' })])), []);
  });

  it("reads the shipped terminals' words", async () => {
    const words = terminalWords(await readDeclarations());
    for (const word of ['windows-terminal', 'windows terminal', 'windows-console', 'wt_session', 'tmux', 'konsole', 'gnome-terminal', 'iterm2', 'x-terminal-emulator', 'macos-terminal']) {
      assert.ok(words.includes(word), `${word} in ${words.join(', ')}`);
    }
    assert.ok(!words.includes('headless'));
  });

  it('stops on a terminal declaration the loader refused, which would read as a fall', () => {
    assert.throws(() => terminalWords(declarations([{ kind: 'refused', id: 'tmux', notices: ['bad apiVersion'] }])), /cannot read the words of tmux \(bad apiVersion\)/);
  });
});

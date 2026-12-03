import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { terminalDeps } from '../testing/adapter-deps.ts';
import { manifestOf, terminalDeclarationData } from '../testing/manifests.ts';
import { defineTerminal, isTerminalAdapter, isTerminalDeclaration, terminalAdapterProblems, terminalDeclarationProblems, UNIX_DESKTOPS, type TerminalDeps } from './terminal-adapter.ts';

const NOT_DEFINED = 'its entry is not made by defineTerminal: it needs a declaration and a create function';

describe('a terminal declaration', () => {
  it('is a declaration whose manifest answers for every terminal feature', () => {
    assert.deepEqual(terminalDeclarationProblems(terminalDeclarationData()), []);
    assert.equal(isTerminalDeclaration(terminalDeclarationData()), true);
  });

  it('is refused with a host manifest', () => {
    const data = terminalDeclarationData({ manifest: manifestOf('host') });
    assert.equal(isTerminalDeclaration(data), false);
    assert.ok(terminalDeclarationProblems(data).includes('its manifest has no row for pane.open'));
    assert.ok(terminalDeclarationProblems(data).includes('its manifest names rules.session-start, which is no terminal feature'));
  });
});

describe("a terminal declaration's place", () => {
  const place = { label: 'Some tab', defaultOn: ['linux'], beside: 'none' };
  const problemsOf = (over: Readonly<Record<string, unknown>>): readonly string[] => terminalDeclarationProblems(terminalDeclarationData({ place: { ...place, ...over } }));

  it('is accepted with every field, inside and platforms too', () => {
    assert.deepEqual(problemsOf({ inside: 'SOME_TERM', platforms: ['linux', 'darwin'], beside: 'split' }), []);
    assert.deepEqual(problemsOf({ beside: 'tab' }), []);
  });

  it('may be left out, so a terminal built for plugin API 1.0.0 still loads', () => {
    assert.deepEqual(terminalDeclarationProblems(terminalDeclarationData({ place: undefined })), []);
  });

  it('is refused when it is no object', () => {
    assert.deepEqual(terminalDeclarationProblems(terminalDeclarationData({ place: 'linux' })), ['its place must say its label, defaultOn and beside']);
  });

  it('is refused with an empty or multi-line label', () => {
    assert.deepEqual(problemsOf({ label: ' ' }), ['its place.label must be one line a person reads']);
    assert.deepEqual(problemsOf({ label: 'a\nb' }), ['its place.label must be one line a person reads']);
  });

  it('is refused when inside is no variable name', () => {
    assert.deepEqual(problemsOf({ inside: 'NOT A NAME' }), ['its place.inside must be the name of an environment variable']);
  });

  it('is refused with an unknown or repeated platform', () => {
    assert.match(problemsOf({ platforms: ['beos'] })[0] ?? '', /^its place\.platforms must name platforms of aix, /);
    assert.match(problemsOf({ defaultOn: ['linux', 'linux'] })[0] ?? '', /^its place\.defaultOn must name platforms of /);
  });

  it('is refused when it is the own terminal of a platform it does not run on', () => {
    assert.deepEqual(problemsOf({ platforms: ['darwin'] }), ['its place.defaultOn must name only platforms of its place.platforms']);
  });

  it('is refused with an unknown way beside', () => {
    assert.deepEqual(problemsOf({ beside: 'window' }), ['its place.beside must be one of split, tab, none']);
  });

  it('takes a window class, and refuses one that is empty, multi-line, too long or no text (plugin API 1.2.0)', () => {
    assert.deepEqual(problemsOf({ windowClass: 'SOME_TERMINAL_WINDOW' }), []);
    const refused = ['its place.windowClass must be a Windows window class name of 1 to 256 characters on one line'];
    for (const windowClass of [' ', 'a\nb', 'x'.repeat(257), 7]) {
      assert.deepEqual(problemsOf({ windowClass }), refused, JSON.stringify(windowClass));
    }
  });
});

describe('the Unix desktops', () => {
  it('are every platform but Windows and macOS', () => {
    assert.deepEqual(UNIX_DESKTOPS, ['aix', 'android', 'cygwin', 'freebsd', 'haiku', 'linux', 'netbsd', 'openbsd', 'sunos']);
  });
});

describe('defineTerminal', () => {
  it('hands back the adapter it is given, whose create builds from the deps', () => {
    const data = terminalDeclarationData();
    assert.ok(isTerminalDeclaration(data));
    const seen: NodeJS.Platform[] = [];
    const adapter = defineTerminal({
      declaration: data,
      create: (deps: TerminalDeps) => {
        seen.push(deps.platform);
        return {};
      },
    });
    assert.equal(adapter.declaration, data);
    assert.deepEqual(adapter.create(terminalDeps()), {});
    assert.deepEqual(seen, ['linux']);
    assert.equal(isTerminalAdapter(adapter), true);
  });
});

describe('a terminal adapter entry', () => {
  it('is refused when it is no declaration beside a create function', () => {
    assert.deepEqual(terminalAdapterProblems({ declaration: terminalDeclarationData() }), [NOT_DEFINED]);
    assert.deepEqual(terminalAdapterProblems(undefined), [NOT_DEFINED]);
    assert.equal(isTerminalAdapter({ declaration: terminalDeclarationData() }), false);
  });

  it('is refused for what is wrong with its declaration', () => {
    assert.deepEqual(terminalAdapterProblems({ declaration: terminalDeclarationData({ name: '' }), create: () => ({}) }), ['it needs a name']);
    assert.deepEqual(terminalAdapterProblems({ create: () => ({}) }), ['its declaration is not an object']);
  });
});

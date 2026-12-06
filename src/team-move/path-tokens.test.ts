import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { absolutePathsIn, isTokenName, pathInForm, resolveTokens, tokenText, tokenizeText, tokensIn, type PathRoot } from './path-tokens.ts';

const WIN_ROOTS: readonly PathRoot[] = [
  { name: 'kitHome', path: 'D:\\u\\.teamrig' },
  { name: 'userHome', path: 'D:\\u' },
];
const POSIX_ROOTS: readonly PathRoot[] = [
  { name: 'kitHome', path: '/u/.teamrig' },
  { name: 'userHome', path: '/u' },
];

describe('isTokenName and tokenText', () => {
  it('takes the four root names and nothing else', () => {
    for (const name of ['kitHome', 'userHome', 'project:app-1', 'team:a.b_c']) {
      assert.equal(isTokenName(name), true, name);
    }
    for (const name of ['kithome', 'project:', 'team:a/b', 'other', 'project:a b']) {
      assert.equal(isTokenName(name), false, name);
    }
  });

  it('writes the native form bare and the rest with their suffix', () => {
    assert.equal(tokenText('kitHome', 'native'), '{{tr:kitHome}}');
    assert.equal(tokenText('team:a', 'json'), '{{tr:team:a|json}}');
  });
});

describe('pathInForm', () => {
  it('writes a Windows path in each form, without a trailing separator', () => {
    assert.equal(pathInForm('D:\\u\\My Files\\', 'native', 'win32'), 'D:\\u\\My Files');
    assert.equal(pathInForm('D:\\u\\My Files', 'slash', 'win32'), 'D:/u/My Files');
    assert.equal(pathInForm('D:\\u\\My Files', 'json', 'win32'), 'D:\\\\u\\\\My Files');
    assert.equal(pathInForm('D:\\u\\My Files', 'url', 'win32'), 'D:/u/My%20Files');
  });

  it('writes a POSIX path the same in the native, slash and json forms', () => {
    for (const form of ['native', 'slash', 'json'] as const) {
      assert.equal(pathInForm('/u/.teamrig/', form, 'linux'), '/u/.teamrig');
    }
  });
});

describe('tokenizeText', () => {
  it('replaces each Windows form with its token and counts per name', () => {
    const text = [
      'native D:\\u\\.teamrig\\teams\\a',
      'slash D:/u/.teamrig/teams',
      'json "D:\\\\u\\\\.teamrig\\\\x"',
      'url file:///D:/u/.teamrig/y',
      'home D:\\u\\code',
    ].join('\n');
    const out = tokenizeText(text, WIN_ROOTS, 'win32');
    assert.equal(
      out.text,
      [
        'native {{tr:kitHome}}\\teams\\a',
        'slash {{tr:kitHome|slash}}/teams',
        'json "{{tr:kitHome|json}}\\\\x"',
        'url file:///{{tr:kitHome|slash}}/y',
        'home {{tr:userHome}}\\code',
      ].join('\n'),
    );
    assert.deepEqual(Object.fromEntries(out.replaced), { kitHome: 4, userHome: 1 });
  });

  it('writes a url-only spelling as the url token', () => {
    const out = tokenizeText('file:///D:/u/My%20Files/a', [{ name: 'project:p', path: 'D:\\u\\My Files' }], 'win32');
    assert.equal(out.text, 'file:///{{tr:project:p|url}}/a');
  });

  it('matches a root only on a whole-path boundary', () => {
    const roots: readonly PathRoot[] = [{ name: 'userHome', path: '/u/a' }];
    const out = tokenizeText('/u/a/x /u/ab /x/u/a "/u/a" /u/a', roots, 'linux');
    assert.equal(out.text, '{{tr:userHome}}/x /u/ab /x/u/a "{{tr:userHome}}" {{tr:userHome}}');
    assert.equal(out.replaced.get('userHome'), 3);
  });

  it('ignores case on Windows and macOS, never on Linux', () => {
    assert.equal(tokenizeText('d:\\U\\.TeamRig\\a', WIN_ROOTS, 'win32').text, '{{tr:kitHome}}\\a');
    assert.equal(tokenizeText('/U/.teamrig', POSIX_ROOTS, 'darwin').text, '{{tr:kitHome}}');
    assert.equal(tokenizeText('/U/.teamrig', POSIX_ROOTS, 'linux').text, '/U/.teamrig');
  });

  it('lets the longest root win: a team inside the kit home inside the user home', () => {
    const roots: readonly PathRoot[] = [...POSIX_ROOTS, { name: 'team:a', path: '/u/.teamrig/teams/a' }];
    const out = tokenizeText('/u/.teamrig/teams/a/rules.md /u/.teamrig/teams/b /u/x', roots, 'linux');
    assert.equal(out.text, '{{tr:team:a}}/rules.md {{tr:kitHome}}/teams/b {{tr:userHome}}/x');
  });

  it('leaves a text with no roots as it was', () => {
    const out = tokenizeText('/u/a', [], 'linux');
    assert.equal(out.text, '/u/a');
    assert.equal(out.replaced.size, 0);
  });
});

describe('resolveTokens', () => {
  it('round-trips a Windows text to another user on another drive', () => {
    const text = 'a D:\\u\\.teamrig\\x\nb "D:\\\\u\\\\.teamrig"\nc D:/u/code';
    const tokenized = tokenizeText(text, WIN_ROOTS, 'win32').text;
    const paths = new Map([
      ['kitHome', 'E:\\w\\.teamrig'],
      ['userHome', 'E:\\w'],
    ]);
    const out = resolveTokens(tokenized, paths, 'win32');
    assert.equal(out.text, 'a E:\\w\\.teamrig\\x\nb "E:\\\\w\\\\.teamrig"\nc E:/w/code');
    assert.deepEqual(out.unmapped, []);
  });

  it('writes a POSIX home in each form a Windows file held', () => {
    const out = resolveTokens('{{tr:kitHome}} {{tr:kitHome|json}} {{tr:kitHome|url}}', new Map([['kitHome', '/w x/.teamrig']]), 'linux');
    assert.equal(out.text, '/w x/.teamrig /w x/.teamrig /w%20x/.teamrig');
  });

  it('leaves a token with no path as written and lists its name once', () => {
    const out = resolveTokens('{{tr:team:b}} {{tr:kitHome}} {{tr:team:b|slash}}', new Map([['kitHome', '/w']]), 'linux');
    assert.equal(out.text, '{{tr:team:b}} /w {{tr:team:b|slash}}');
    assert.deepEqual(out.unmapped, ['team:b']);
  });
});

describe('tokensIn', () => {
  it('finds each token with its form and line', () => {
    assert.deepEqual(tokensIn('x\n{{tr:kitHome}} y\n\nz {{tr:project:p|url}}'), [
      { name: 'kitHome', form: 'native', line: 2 },
      { name: 'project:p', form: 'url', line: 4 },
    ]);
  });

  it('finds none in plain text or a near miss', () => {
    assert.deepEqual(tokensIn('{{ tr:kitHome }} {tr:kitHome} {{tr:kitHome|bad}}'), []);
  });
});

describe('absolutePathsIn', () => {
  it('finds drive, JSON-escaped, UNC and POSIX paths with their lines', () => {
    const text = ['a C:\\data\\x', 'b "C:\\\\data\\\\y"', 'c \\\\host\\share\\z', 'd "\\\\\\\\host\\\\share"', 'e /srv/app/log'].join('\n');
    assert.deepEqual(absolutePathsIn(text), [
      { path: 'C:\\data\\x', line: 1 },
      { path: 'C:\\\\data\\\\y', line: 2 },
      { path: '\\\\host\\share\\z', line: 3 },
      { path: '\\\\\\\\host\\\\share', line: 4 },
      { path: '/srv/app/log', line: 5 },
    ]);
  });

  it('ignores URLs, relative paths, a single POSIX name and paths after a token', () => {
    const text = 'https://example.com/a/b ./a/b a/b/c /tmp {{tr:kitHome}}/teams/a {{tr:kitHome}}\\teams';
    assert.deepEqual(absolutePathsIn(text), []);
  });

  it("ignores a JSON-escaped path's tail after a token, a server with no share, a bare drive and a JSON escape after a drive letter", () => {
    const text = [
      '"{{tr:userHome|json}}\\\\.claude\\\\projects\\\\x"',
      'see {{tr:kitHome}}\\\\tasks\\\\T1\\\\a.ps1',
      '"\\\\a\\" "\\\\\\\\a\\\\" "\\\\a\\\\a"',
      '"x:\\" "m:\\u0027" "x:\\u0027 y"',
    ].join('\n');
    assert.deepEqual(absolutePathsIn(text), []);
  });

  it('ignores the device and kernel paths every machine has', () => {
    assert.deepEqual(absolutePathsIn('2>/dev/null cat /proc/1/status /sys/class/x'), []);
  });

  it('still finds a drive path whose first name starts with u, and a path after a bracket or a comma', () => {
    assert.deepEqual(absolutePathsIn('C:\\users\\a [/srv/a/b],/opt/x/y'), [
      { path: 'C:\\users\\a', line: 1 },
      { path: '/srv/a/b', line: 1 },
      { path: '/opt/x/y', line: 1 },
    ]);
  });
});

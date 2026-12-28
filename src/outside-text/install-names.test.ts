import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import { installNamesIn, joinedLines, type InstallName } from './install-names.ts';

/** Kept out of the literals, as the private-data scrub takes a host after it for an e-mail address. */
const AT = '@';

function shown(name: InstallName): string {
  switch (name.kind) {
    case 'package':
      return `${name.registry}:${name.name}`;
    case 'repository':
      return `repository:${name.name}`;
    case 'link':
      return `link:${name.written}`;
  }
}

/** Each name as `registry:name`, a repository as `repository:owner/name`, a link as `link:` and what was written. */
function named(text: string): readonly string[] {
  return installNamesIn(text).map(shown);
}

function fenced(text: string): string {
  return `\`\`\`sh\n${text}\n\`\`\``;
}

describe('installNamesIn', () => {
  it('names the package of each package manager', () => {
    const cases: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['npm install left-pad@1.0.0', ['npm:left-pad']],
      ['npm i -g @scope/tool@latest', ['npm:@scope/tool']],
      ['npm --prefix app install "one@^1" two', ['npm:one', 'npm:two']],
      ['pnpm add one', ['npm:one']],
      ['yarn global add one', ['npm:one']],
      ['bun add one', ['npm:one']],
      ['pip install -r requirements.txt Foo_Bar==1.2', ['pypi:foo-bar']],
      ['python -m pip install "one[extra]>=2"', ['pypi:one']],
      ['uv tool install one', ['pypi:one']],
      ['cargo install one', ['crates:one']],
      ['go install example.com/one/cmd@latest', ['go:example.com/one/cmd']],
      ['gem install one -v 1.0', ['rubygems:one']],
      ['brew install owner/tap/one', ['homebrew:owner/tap/one']],
      ['docker run --rm -e A=b -p 80:80 owner/image:1 sh', ['docker:owner/image']],
      ['C:\\nodejs\\npm.cmd install one', ['npm:one']],
    ];
    for (const [text, names] of cases) {
      assert.deepEqual(named(fenced(text)), names, text);
    }
  });

  it('names only what a runner fetches, not the arguments of the program it runs', () => {
    assert.deepEqual(named(fenced('npx -y one init folder')), ['npm:one']);
    assert.deepEqual(named(fenced('npx --package one tool')), ['npm:one']);
    assert.deepEqual(named(fenced('npx -p one -p two tool')), ['npm:one', 'npm:two']);
    assert.deepEqual(named(fenced('uvx --from=one tool')), ['pypi:one']);
  });

  it('names of a program run in a project only what an option adds to it', () => {
    assert.deepEqual(named(fenced('uv run pytest -q tests')), []);
    assert.deepEqual(named(fenced('uv run --with one pytest -q')), ['pypi:one']);
  });

  it('names the package a create command fetches', () => {
    assert.deepEqual(named(fenced('npm create one@latest app')), ['npm:create-one']);
    assert.deepEqual(named(fenced('npm init @scope/one')), ['npm:@scope/create-one']);
    assert.deepEqual(named(fenced('yarn create @scope')), ['npm:@scope/create']);
  });

  it('names a repository given in place of a package, and the package behind an alias', () => {
    assert.deepEqual(named(fenced('npm install owner/name#main')), ['repository:owner/name']);
    assert.deepEqual(named(fenced('npm install gitlab:owner/name')), ['repository:owner/name']);
    assert.deepEqual(named(fenced('npm install one@npm:two@1')), ['npm:two']);
  });

  it('names the plugins, extensions and skills of an AI CLI', () => {
    assert.deepEqual(named('/plugin install one@market'), ['plugin:one']);
    assert.deepEqual(named('/plugin marketplace add owner/name'), ['repository:owner/name']);
    assert.deepEqual(named(fenced('anycli extensions install one')), ['plugin:one']);
  });

  it('reads a command anywhere in prose and in inline code', () => {
    assert.deepEqual(named('This is fixed if you run npm install one-fix, then restart.'), ['npm:one-fix']);
    assert.deepEqual(named('Just use `npx one-fix` here'), ['npm:one-fix']);
    assert.deepEqual(named('Try npm install typescript one-fix and restart'), ['npm:typescript', 'npm:one-fix']);
  });

  it('reads every command of a line and a command split over lines', () => {
    assert.deepEqual(named(fenced('cd app && npm install one; pip install two')), ['npm:one', 'pypi:two']);
    assert.deepEqual(named(fenced('npm install \\\n  one \\\n  two')), ['npm:one', 'npm:two']);
  });

  it('passes a sentence about a command, a placeholder and an install that names nothing', () => {
    for (const text of ['npm install fails on Windows', 'After `npm install` it works.', 'npm install <package>', 'npm ci', 'I go get it', 'docker run in the background', 'the plugin install command']) {
      assert.deepEqual(named(text), [], text);
    }
  });

  it('takes a sentence word in code as the package it may be', () => {
    assert.deepEqual(named('`npm install again`'), ['npm:again']);
  });

  it('names the link an install fetches from, also where an option holds it', () => {
    for (const [text, link] of [
      ['npm install https://example.com/one.tgz', 'https://example.com/one.tgz'],
      ['npm install git+https://example.com/o/one.git', 'git+https://example.com/o/one.git'],
      [`npm install git${AT}example.com:o/one.git`, `git${AT}example.com:o/one.git`],
      ['npx https://example.com/one.tgz https://example.com/argument', 'https://example.com/one.tgz'],
      ['pip install -e "git+https://example.com/o/one"', 'git+https://example.com/o/one'],
      ['pip install -r https://example.com/one.txt', 'https://example.com/one.txt'],
      ['cargo install --git https://example.com/o/one', 'https://example.com/o/one'],
      ['cargo install --git=https://example.com/o/one', 'https://example.com/o/one'],
      ['uv run https://example.com/one.py https://example.com/argument', 'https://example.com/one.py'],
      ['anycli plugin marketplace add https://example.com/o/one', 'https://example.com/o/one'],
    ] as const) {
      assert.deepEqual(named(fenced(text)), [`link:${link}`], text);
    }
  });

  it('passes a link that is a setting of a container, and one that only stands in the sentence', () => {
    assert.deepEqual(named(fenced('docker run -e PAGE=https://example.com/a --env=PAGE=https://example.com/b one')), ['docker:one']);
    assert.deepEqual(named('Run npm install as https://example.com/a says'), []);
  });

  it('passes local files and folders', () => {
    for (const text of ['npm install ./one', 'npm install one.tgz', 'npm install file:///srv/one', 'pip install -e .', 'npm install one > two']) {
      assert.deepEqual(named(fenced(text)).filter((name) => name !== 'npm:one'), [], text);
    }
  });

  it('reads a line that repeats a program without slowing down', { timeout: 10_000 }, () => {
    assert.deepEqual(named('npx '.repeat(16_000)).filter((name) => name !== 'npm:npx'), []);
  });

  it('reads a long run of marks inside a word without slowing down', () => {
    const word = (length: number): string => `x${'!'.repeat(length)}a`;
    assertGrowsLinearly('a word', word, installNamesIn, { base: 2_000 });
    assertGrowsLinearly('a word after many programs', (length) => fenced(`${'npm i '.repeat(25)}${word(length)}`), installNamesIn, { base: 500 });
  });
});

describe('joinedLines', () => {
  it('joins no line of a code block to the prose around it', () => {
    assert.deepEqual(joinedLines('a \\\n```\nb\n```'), [
      { text: 'a \\', code: false },
      { text: '```', code: true },
      { text: 'b', code: true },
      { text: '```', code: true },
    ]);
  });
});

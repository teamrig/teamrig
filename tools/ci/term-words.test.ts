import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Declarations } from '../../src/composition/loader.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { type TextFile, hitLine, isTermFile, termHits, termNames, termRules } from './term-words.ts';

const RULES = termRules({ services: ['GitHub', 'Jira', 'Local', 'Mastodon'], clis: ['Claude Code', 'Codex CLI', 'Codex'] });
const lines = (files: readonly TextFile[]): readonly string[] => termHits(files, RULES).map(hitLine);

describe('term-words', () => {
  it('reads Markdown and TypeScript outside the specs, the fakes, the glossary and the release history', () => {
    assert.equal(isTermFile('docs/glossary.md'), false);
    assert.equal(isTermFile('README.md'), true);
    assert.equal(isTermFile('docs/guides/start-here.md'), true);
    assert.equal(isTermFile('src/core/version.ts'), true);
    assert.equal(isTermFile('src/core/version.test.ts'), false);
    assert.equal(isTermFile('src/testing/fake-host.ts'), false);
    assert.equal(isTermFile('CHANGELOG.md'), false);
    assert.equal(isTermFile('plugins/teamrig/CHANGELOG.md'), false);
    assert.equal(isTermFile('package.json'), false);
  });

  it('takes the names from the declarations, with the short form of an AI CLI named "<name> CLI"', async () => {
    assert.deepEqual(termNames(await readDeclarations()), {
      services: ['GitHub', 'Jira', 'Local', 'Mastodon'],
      clis: ['Claude Code', 'Codex CLI', 'Codex', 'Antigravity CLI', 'Antigravity', 'OpenCode'],
    });
  });

  it('stops on a declaration the loader refused, which would let its name pass', () => {
    const declarations: Declarations = { hosts: [], connectors: [{ kind: 'refused', id: 'jira', notices: ['bad apiVersion'] }], terminals: [] };
    assert.throws(() => termNames(declarations), /cannot read the connector name of jira \(bad apiVersion\)/);
  });

  it('refuses a service named as an adapter or a plugin, an AI CLI named as a connector, and "connector adapter"', () => {
    const text = ['The Jira adapter reads issues.', 'Install the GitHub plugin.', 'The Codex connector runs it.', 'Each connector adapter declares it.', 'The Claude Code Connectors page.'].join('\n');
    assert.deepEqual(lines([{ path: 'docs/a.md', text }]), [
      'docs/a.md:1: "Jira adapter": the word for it is connector (docs/glossary.md)',
      'docs/a.md:2: "GitHub plugin": the word for it is connector (docs/glossary.md)',
      'docs/a.md:3: "Codex connector": the word for it is adapter (docs/glossary.md)',
      'docs/a.md:4: "connector adapter": the word for it is connector (docs/glossary.md)',
      'docs/a.md:5: "Claude Code Connectors": the word for it is adapter (docs/glossary.md)',
    ]);
  });

  it('finds a phrase broken over lines, at the line it starts on', () => {
    assert.deepEqual(lines([{ path: 'src/a.ts', text: '// one\n// the Jira\n// adapter reads it\n' }]), []);
    assert.deepEqual(lines([{ path: 'docs/a.md', text: 'one\nthe Jira\nadapter reads it\n' }]), [
      'docs/a.md:2: "Jira adapter": the word for it is connector (docs/glossary.md)',
    ]);
  });

  it('passes the right words, and a common word that is a name only in its declared spelling', () => {
    const text = [
      'The Jira connector reads issues; the Codex CLI adapter runs it.',
      'Install the teamrig plugin with Claude Code.',
      'A local adapter writes nothing; the GitHubby plugin is no connector.',
    ].join('\n');
    assert.deepEqual(lines([{ path: 'docs/a.md', text }]), []);
  });

  it('skips the files the check does not read', () => {
    const text = 'The Jira adapter.';
    assert.deepEqual(lines([{ path: 'CHANGELOG.md', text }, { path: 'src/a.test.ts', text }, { path: 'src/testing/fake.ts', text }]), []);
  });

  it('lists the hits by file, then line', () => {
    const files = [
      { path: 'docs/b.md', text: 'x\nJira adapter' },
      { path: 'docs/a.md', text: 'connector adapter\nx\nGitHub plugin' },
    ];
    assert.deepEqual(
      termHits(files, RULES).map(({ path, line }) => `${path}:${line}`),
      ['docs/a.md:1', 'docs/a.md:3', 'docs/b.md:2'],
    );
  });
});

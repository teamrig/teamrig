import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { unsupported } from '../ports/host/index.ts';
import { hostDeclarationData, manifestOf } from '../testing/manifests.ts';
import { defineHost, hostAdapterProblems, hostDeclarationProblems, isHostAdapter, isHostDeclaration, NO_AGENT_MARK, type HostDeps } from './host.ts';

const NOT_DEFINED = 'its entry is not made by defineHost: it needs a declaration and a create function';

describe('a host declaration', () => {
  it('is a declaration whose manifest answers for every host feature', () => {
    assert.deepEqual(hostDeclarationProblems(hostDeclarationData()), []);
    assert.equal(isHostDeclaration(hostDeclarationData()), true);
  });

  it('is refused with a connector manifest', () => {
    const data = hostDeclarationData({ manifest: manifestOf('connector') });
    assert.equal(isHostDeclaration(data), false);
    assert.ok(hostDeclarationProblems(data).includes('its manifest has no row for rules.session-start'));
    assert.ok(hostDeclarationProblems(data).includes('its manifest names tracker.comment, which is no host feature'));
  });

  it("is refused with no mark of an agent's run, and told what to declare", () => {
    for (const sessionVariables of [undefined, {}, { identity: [] }, { marks: [], identity: [] }]) {
      const data = hostDeclarationData({ sessionVariables });
      assert.equal(isHostDeclaration(data), false);
      assert.ok(hostDeclarationProblems(data).includes(NO_AGENT_MARK), JSON.stringify(sessionVariables));
    }
    assert.match(NO_AGENT_MARK, /sessionVariables\.marks must name an environment variable the tool sets in what its agent runs/);
  });

  it('is refused when a session variable it declares is no variable name', () => {
    const marks = 'its sessionVariables.marks must be names of environment variables';
    const identity = 'its sessionVariables.identity must be names of environment variables, an empty list when it has none';
    assert.deepEqual(hostDeclarationProblems(hostDeclarationData({ sessionVariables: { marks: ['SOME CLI'], identity: [] } })), [marks]);
    assert.deepEqual(hostDeclarationProblems(hostDeclarationData({ sessionVariables: { marks: 'SOME_CLI', identity: [] } })), [marks]);
    assert.deepEqual(hostDeclarationProblems(hostDeclarationData({ sessionVariables: { marks: ['SOME_CLI'], identity: ['1ST'] } })), [identity]);
    assert.deepEqual(hostDeclarationProblems(hostDeclarationData({ sessionVariables: { marks: ['SOME_CLI'] } })), [identity]);
  });

  it('declares its marks and the other variables that say who a session is', () => {
    assert.deepEqual(hostDeclarationProblems(hostDeclarationData({ sessionVariables: { marks: ['SOME_CLI', '_agent2'], identity: ['SOME_CLI_SESSION'] } })), []);
  });

  it('is refused when its repository globs are missing or not strings, and takes an empty list (T3448)', () => {
    const problem = 'its repoGlobs must be review globs, an empty list when it has none';
    for (const repoGlobs of [undefined, 'SOME.md', [1], ['SOME.md', null]]) {
      const data = hostDeclarationData({ repoGlobs });
      assert.deepEqual(hostDeclarationProblems(data), [problem], JSON.stringify(repoGlobs));
      assert.equal(isHostDeclaration(data), false, JSON.stringify(repoGlobs));
    }
    assert.deepEqual(hostDeclarationProblems(hostDeclarationData({ repoGlobs: ['SOME.md', '**/.some/**'] })), []);
  });

  it('may name the links its tool writes, each one whole page and never a site (T7901)', () => {
    const problem = 'its ownLinks must be whole https links, each with a path and no user name, port, query or fragment';
    const page = 'https://some.example/cli';
    for (const ownLinks of [
      page,
      [1],
      [page, 'some.example/cli'],
      ['http://some.example/cli'],
      ['https://some.example'],
      ['https://some.example/'],
      ['https://dana@localhost/cli'],
      ['https://some.example:8443/cli'],
      ['https://some.example/cli?'],
      ['https://some.example/cli?from=pr'],
      ['https://some.example/cli#top'],
      ['https://SOME.example/cli'],
      ['https://some.example/x/../cli'],
    ]) {
      const data = hostDeclarationData({ ownLinks });
      assert.deepEqual(hostDeclarationProblems(data), [problem], JSON.stringify(ownLinks));
      assert.equal(isHostDeclaration(data), false, JSON.stringify(ownLinks));
    }
    assert.deepEqual(hostDeclarationProblems(hostDeclarationData({ ownLinks: [page] })), []);
    assert.deepEqual(hostDeclarationProblems(hostDeclarationData({ ownLinks: [] })), []);
  });
});

describe('defineHost', () => {
  it('hands back the adapter it is given, whose create builds its ports from the deps', () => {
    const data = hostDeclarationData();
    assert.ok(isHostDeclaration(data));
    const adapter = defineHost({
      declaration: data,
      create: (deps: HostDeps) => ({
        hooks: unsupported(`no hooks on ${deps.platform}`),
        toolCall: unsupported('no tool call'),
        transcripts: unsupported('no session log'),
        transcriptFiles: unsupported('no session files'),
        usage: unsupported('no call is priced'),
        statusLine: unsupported('no status line is drawn'),
        paths: unsupported('no folder is known'),
        secrets: unsupported('no secret file is known'),
        permissions: unsupported('no permission rule is kept'),
        plugin: unsupported('no plugin is installed'),
        launcher: unsupported('no session is told'),
        models: unsupported('no models are known'),
        steps: unsupported('no steps are known'),
        userHooks: unsupported('no hooks file is kept'),
        pluginSkills: unsupported('no skills folder is kept'),
        moveFiles: unsupported('no file moves'),
        account: unsupported('no sign-in is read'),
      }),
    });
    assert.equal(adapter.declaration, data);
    assert.deepEqual(adapter.create({ env: {}, platform: 'linux', run: () => Promise.reject(new Error('no program runs here')) }), {
      hooks: { kind: 'unsupported', notice: 'no hooks on linux' },
      toolCall: { kind: 'unsupported', notice: 'no tool call' },
      transcripts: { kind: 'unsupported', notice: 'no session log' },
      transcriptFiles: { kind: 'unsupported', notice: 'no session files' },
      usage: { kind: 'unsupported', notice: 'no call is priced' },
      statusLine: { kind: 'unsupported', notice: 'no status line is drawn' },
      paths: { kind: 'unsupported', notice: 'no folder is known' },
      secrets: { kind: 'unsupported', notice: 'no secret file is known' },
      permissions: { kind: 'unsupported', notice: 'no permission rule is kept' },
      plugin: { kind: 'unsupported', notice: 'no plugin is installed' },
      launcher: { kind: 'unsupported', notice: 'no session is told' },
      models: { kind: 'unsupported', notice: 'no models are known' },
      steps: { kind: 'unsupported', notice: 'no steps are known' },
      userHooks: { kind: 'unsupported', notice: 'no hooks file is kept' },
      pluginSkills: { kind: 'unsupported', notice: 'no skills folder is kept' },
      moveFiles: { kind: 'unsupported', notice: 'no file moves' },
      account: { kind: 'unsupported', notice: 'no sign-in is read' },
    });
    assert.equal(isHostAdapter(adapter), true);
  });
});

describe('a host adapter entry', () => {
  it('is refused when it is no declaration beside a create function', () => {
    assert.deepEqual(hostAdapterProblems({ declaration: hostDeclarationData() }), [NOT_DEFINED]);
    assert.deepEqual(hostAdapterProblems(undefined), [NOT_DEFINED]);
    assert.equal(isHostAdapter({ declaration: hostDeclarationData() }), false);
  });

  it('is refused for what is wrong with its declaration', () => {
    assert.deepEqual(hostAdapterProblems({ declaration: hostDeclarationData({ name: '' }), create: () => ({}) }), ['it needs a name']);
    assert.deepEqual(hostAdapterProblems({ create: () => ({}) }), ['its declaration is not an object']);
  });

  it("is refused when its declaration names no mark of an agent's run", () => {
    const markless = { declaration: hostDeclarationData({ sessionVariables: { marks: [], identity: ['SOME_CLI_SESSION'] } }), create: () => ({}) };
    assert.deepEqual(hostAdapterProblems(markless), [NO_AGENT_MARK]);
    assert.equal(isHostAdapter(markless), false);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BOUNDARY_RULES, type SourceFile, boundaryCounts, boundaryFindings, findingLine, ruleCounts } from './boundaries.ts';

const file = (path: string, ...lines: readonly string[]): SourceFile => ({ path, text: lines.join('\n') });
/** One file's findings, each as `<line> <rule> <detail>`. */
const found = (source: SourceFile): string[] => boundaryFindings([source]).map((finding) => `${finding.line} ${finding.rule} ${finding.detail}`);

describe('boundaryFindings: what the core imports', () => {
  it('finds a core file importing another src folder, by its line and the file it reaches', () => {
    const core = file('src/core/run.ts', "import { join } from 'node:path';", "import { a } from './a.ts';", "import { b } from '../cli/b.ts';", "export { c } from '../register/c.ts';");
    assert.deepEqual(found(core), ['3 core-imports src/cli/b.ts', '4 core-imports src/register/c.ts']);
  });

  it('reads a dynamic import, a bare import, double quotes and two imports on one line', () => {
    const core = file('src/core/run.ts', "const b = await import('../cli/b.ts');", "import '../cli/c.ts';", 'import { d } from "../cli/d.ts"; import { e } from "../cli/e.ts";');
    assert.deepEqual(found(core), ['1 core-imports src/cli/b.ts', '2 core-imports src/cli/c.ts', '3 core-imports src/cli/d.ts', '3 core-imports src/cli/e.ts']);
  });

  it('lets a core spec use the fakes, and no other core file', () => {
    assert.deepEqual(found(file('src/core/run.test.ts', "import { fake } from '../testing/fake.ts';", "import { b } from '../cli/b.ts';")), ['2 core-imports src/cli/b.ts']);
    assert.deepEqual(found(file('src/core/run.ts', "import { fake } from '../testing/fake.ts';")), ['1 core-imports src/testing/fake.ts', '1 fakes-reach src/testing/fake.ts']);
  });

  it('holds only what the core imports from src, and only the core', () => {
    assert.deepEqual(found(file('src/core/run.ts', "import { root } from '../../tools/lib/root.ts';")), []);
    assert.deepEqual(found(file('src/cli/run.ts', "import { b } from '../register/b.ts';")), []);
  });
});

describe('boundaryFindings: who imports an adapter', () => {
  it('finds an import of an adapter from another src folder and from the tools', () => {
    assert.deepEqual(found(file('src/cli/run.ts', "import host from '../adapters/hosts/first/index.ts';")), ['1 adapter-reach src/adapters/hosts/first/index.ts']);
    assert.deepEqual(found(file('tools/docs/pages/draw.ts', "import host from '../../../src/adapters/hosts/first/index.ts';")), ['1 adapter-reach src/adapters/hosts/first/index.ts']);
  });

  it('refuses shipped code importing an adapter, and lets the spec beside it and the fakes drive one', () => {
    const adapter = "import { isIssueQuery } from '../adapters/connectors/first/testing/requests.ts';";
    assert.deepEqual(found(file('src/cli/issue-sync.ts', adapter)), ['1 adapter-reach src/adapters/connectors/first/testing/requests.ts']);
    assert.deepEqual(found(file('src/cli/issue-sync.test.ts', adapter)), []);
    assert.deepEqual(found(file('src/testing/cli-harness.ts', adapter)), []);
  });

  it('lets no spec or fake outside src reach an adapter, and no shipped file whose name only holds the word test', () => {
    const adapter = "import host from '../../../src/adapters/hosts/first/index.ts';";
    assert.deepEqual(found(file('tools/docs/pages/draw.test.ts', adapter)), ['1 adapter-reach src/adapters/hosts/first/index.ts']);
    assert.deepEqual(found(file('tools/docs/testing/draw.ts', adapter)), ['1 adapter-reach src/adapters/hosts/first/index.ts']);
    assert.deepEqual(found(file('src/cli/test.ts', "import host from '../adapters/hosts/first/index.ts';")), ['1 adapter-reach src/adapters/hosts/first/index.ts']);
  });

  it('still holds a core spec importing an adapter to the core rule', () => {
    assert.deepEqual(found(file('src/core/run.test.ts', "import host from '../adapters/hosts/first/index.ts';")), ['1 core-imports src/adapters/hosts/first/index.ts']);
  });

  it('counts a core file importing an adapter under both rules', () => {
    assert.deepEqual(found(file('src/core/run.ts', "import host from '../adapters/hosts/first/index.ts';")), ['1 core-imports src/adapters/hosts/first/index.ts', '1 adapter-reach src/adapters/hosts/first/index.ts']);
  });

  it('lets the composition and its specs import an adapter', () => {
    assert.deepEqual(found(file('src/composition/loader.ts', "const host = await import('../adapters/hosts/first/index.ts');")), []);
    assert.deepEqual(found(file('src/composition/loader.test.ts', "import host from '../adapters/hosts/first/index.ts';")), []);
  });
});

describe('boundaryFindings: what an adapter imports', () => {
  it("lets an adapter import its own folder, from any depth in it, and the plugin API's one file", () => {
    assert.deepEqual(found(file('src/adapters/hosts/first/index.ts', "import { declaration } from './declaration.ts';", "import { defineHost } from '../../../plugin-api/index.ts';")), []);
    assert.deepEqual(found(file('src/adapters/hosts/first/hooks/read.ts', "import { declaration } from '../declaration.ts';")), []);
  });

  it('finds an adapter importing the core, a file inside the plugin API or another adapter', () => {
    const adapter = file('src/adapters/connectors/second/index.ts', "import { isRecord } from '../../../core/guards.ts';", "import type { Host } from '../../../plugin-api/host.ts';", "import other from '../third/index.ts';");
    assert.deepEqual(found(adapter), ['1 adapter-imports src/core/guards.ts', '2 adapter-imports src/plugin-api/host.ts', '3 adapter-imports src/adapters/connectors/third/index.ts']);
  });

  it('lets an adapter spec use the fakes, and no other adapter file', () => {
    assert.deepEqual(found(file('src/adapters/hosts/first/index.test.ts', "import { hostDeps } from '../../../testing/adapter-deps.ts';")), []);
    assert.deepEqual(found(file('src/adapters/hosts/first/index.ts', "import { hostDeps } from '../../../testing/adapter-deps.ts';")), ['1 adapter-imports src/testing/adapter-deps.ts', '1 fakes-reach src/testing/adapter-deps.ts']);
  });

  it("lets an adapter spec bind its contracts from the conformance kit's one file, and no other adapter file", () => {
    const kit = "import { bind } from '../../../conformance/index.ts';";
    assert.deepEqual(found(file('src/adapters/hosts/first/contracts.test.ts', kit, "import { defineContract } from '../../../conformance/contract.ts';")), ['2 adapter-imports src/conformance/contract.ts']);
    assert.deepEqual(found(file('src/adapters/hosts/first/index.ts', kit)), ['1 adapter-imports src/conformance/index.ts']);
  });

  it('holds a file above the adapter folders to its own folder', () => {
    const shared = file('src/adapters/hosts/shared.ts', "import first from './first/index.ts';", "import second from '../connectors/second/index.ts';");
    assert.deepEqual(found(shared), ['2 adapter-imports src/adapters/connectors/second/index.ts']);
  });
});

describe('boundaryFindings: who imports the fakes', () => {
  it('finds shipped code of src importing a fake, which may import an adapter, and lets a spec and another fake', () => {
    const fake = "import { FakeTool } from '../testing/fake-tool.ts';";
    assert.deepEqual(found(file('src/cli/issue-sync.ts', fake)), ['1 fakes-reach src/testing/fake-tool.ts']);
    assert.deepEqual(found(file('src/cli/issue-sync.test.ts', fake)), []);
    assert.deepEqual(found(file('src/testing/cli-harness.ts', "import { FakeTool } from './fake-tool.ts';")), []);
    assert.deepEqual(found(file('src/testing/cli-harness.test.ts', "import { FakeTool } from './fake-tool.ts';")), []);
  });

  it('holds the composition too, and a shipped file whose name only holds the word test', () => {
    assert.deepEqual(found(file('src/composition/adapters.ts', "import { FakeTool } from '../testing/fake-tool.ts';")), ['1 fakes-reach src/testing/fake-tool.ts']);
    assert.deepEqual(found(file('src/cli/test.ts', "import { FakeTool } from '../testing/fake-tool.ts';")), ['1 fakes-reach src/testing/fake-tool.ts']);
  });

  it('reads no file outside src: the tools ship nothing', () => {
    assert.deepEqual(found(file('tools/ci/draw.ts', "import { FakeTool } from '../../src/testing/fake-tool.ts';")), []);
  });
});

describe('boundaryFindings: lines naming a tool', () => {
  it('finds each line naming a tool, inside a longer word and in any case, each name once', () => {
    const core = file('src/core/run.ts', 'const claudeSession = claude();', 'const plain = 2;', 'const GITHUB_TOKEN = env.GitHub ?? codex;', '// jira and grok');
    assert.deepEqual(found(core), ['1 tool-names claude', '3 tool-names github, codex', '4 tool-names jira, grok']);
  });

  it('reads no adapter, composition, fake, spec or file outside src', () => {
    for (const path of ['src/adapters/hosts/first/index.ts', 'src/composition/adapters.ts', 'src/testing/fake-claude.ts', 'src/core/run.test.ts', 'tools/ci/run.ts']) {
      assert.deepEqual(found(file(path, 'const claudeSession = 1;')), [], path);
    }
  });

  it("lists the files in their order, a file's imports before its tool names", () => {
    const findings = boundaryFindings([file('src/cli/b.ts', 'const codexHome = 1;', "import host from '../adapters/hosts/first/index.ts';"), file('src/core/a.ts', "import { b } from '../cli/b.ts';")]);
    assert.deepEqual(findings.map(findingLine), ['src/cli/b.ts:2: adapter-reach: src/adapters/hosts/first/index.ts', 'src/cli/b.ts:1: tool-names: codex', 'src/core/a.ts:1: core-imports: src/cli/b.ts']);
  });
});

describe('boundaryFindings: who opens an outside text', () => {
  /** Built from two parts, so that this spec is no finding of the repo's own check. */
  const opener = ['open', 'OutsideText'].join('');

  it('finds an import, an alias, a call and a comment naming the opener, in src, an adapter, a fake, a spec and the tools', () => {
    const lines = [`import { ${opener} as raw } from '../outside-text/outside-text.ts';`, 'const plain = 1;', `const text = held.${opener}(body);`, `// ${opener}`];
    for (const path of ['src/cli/run.ts', 'src/adapters/connectors/first/index.ts', 'src/testing/fake.ts', 'src/cli/run.test.ts', 'tools/ci/run.ts', 'src/outside-text/screen.ts']) {
      const openers = boundaryFindings([file(path, ...lines)]).filter(({ rule }) => rule === 'outside-text-reach');
      assert.deepEqual(openers.map(({ line, detail }) => [line, detail]), [[1, opener], [3, opener], [4, opener]], path);
    }
  });

  it('lets the module that makes it, the gateway, the hash and their specs name it', () => {
    for (const name of ['outside-text.ts', 'outside-text.test.ts', 'gateway.ts', 'gateway.test.ts', 'hash.ts', 'hash.test.ts']) {
      assert.deepEqual(found(file(`src/outside-text/${name}`, `${opener}(text);`)), [], name);
    }
    assert.deepEqual(found(file('src/issues/gateway.ts', `${opener}(text);`)), [`1 outside-text-reach ${opener}`]);
  });

  it('finds no longer word that only holds the name', () => {
    assert.deepEqual(found(file('src/cli/run.ts', `re${opener}();`, `${opener}s();`)), []);
  });
});

describe('boundaryFindings: who makes and who opens a checked post', () => {
  /** Built from two parts, so that this spec is no finding of the repo's own check. */
  const maker = ['checked', 'PostText'].join('');
  const opener = ['open', 'PostText'].join('');
  const made = `${maker}(text);`;
  const opened = `${opener}(post);`;

  it('finds an import, an alias, a call and a comment naming either, in a command, a host adapter, a spec and the tools', () => {
    const lines = [`import { ${maker} as pass, ${opener} } from '../outside-text/post-text.ts';`, 'const plain = 1;', `// ${maker}`, opened];
    for (const path of ['src/cli/run.ts', 'src/adapters/hosts/first/index.ts', 'src/cli/run.test.ts', 'tools/ci/run.ts', 'src/outside-text/gateway.ts']) {
      const named = boundaryFindings([file(path, ...lines)]).filter(({ rule }) => rule === 'post-text-reach');
      assert.deepEqual(named.map(({ line, detail }) => [line, detail]), [[1, maker], [1, opener], [3, maker], [4, opener]], path);
    }
  });

  it('lets the module that makes a post, the gate and their specs name both', () => {
    for (const name of ['post-text.ts', 'post-text.test.ts', 'post-gate.ts', 'post-gate.test.ts']) {
      assert.deepEqual(found(file(`src/outside-text/${name}`, made, opened)), [], name);
    }
    assert.deepEqual(found(file('src/issues/post-gate.ts', made, opened)), [`1 post-text-reach ${maker}`, `2 post-text-reach ${opener}`]);
  });

  it('lets the hash, the plugin API, a connector, a fake and the conformance kit open a post, and none of them make one', () => {
    for (const path of ['src/outside-text/hash.ts', 'src/outside-text/hash.test.ts', 'src/plugin-api/index.ts', 'src/plugin-api/index.test.ts', 'src/adapters/connectors/first/host.ts', 'src/adapters/connectors/first/host.test.ts', 'src/testing/fake-host.ts', 'src/conformance/connector/posts.ts']) {
      assert.deepEqual(found(file(path, opened, made)), [`2 post-text-reach ${maker}`], path);
    }
  });

  it('finds no longer word that only holds a name', () => {
    assert.deepEqual(found(file('src/cli/run.ts', `un${maker}();`, `${opener}s();`)), []);
  });

  /** Each way to a checked post beside the maker, the files that may name it, and some that may not. */
  const ways = [
    {
      name: ['rewritten', 'Post'].join(''),
      may: ['src/outside-text/post-gate.ts', 'src/outside-text/post-gate.test.ts', 'src/issues/reply.ts'],
      mayNot: ['src/issues/write.ts', 'src/cli/commands/issue.ts', 'src/adapters/connectors/first/host.ts', 'src/testing/fake-host.ts', 'src/plugin-api/index.ts'],
    },
    {
      name: ['post', 'Gate'].join(''),
      may: ['src/outside-text/post-gate.ts', 'src/outside-text/case-post.ts', 'src/cli/team-post-gate.ts', 'src/testing/open-gate.ts'],
      mayNot: ['src/cli/commands/issue.ts', 'src/issues/reply.ts', 'src/adapters/connectors/first/host.ts', 'src/conformance/connector/tracker.ts', 'src/plugin-api/index.ts'],
    },
    {
      name: ['case', 'Post'].join(''),
      may: ['src/outside-text/case-post.ts', 'src/outside-text/case-post.test.ts', 'src/plugin-api/index.ts', 'src/plugin-api/index.test.ts', 'src/conformance/connector/tracker.ts'],
      mayNot: ['src/cli/commands/issue.ts', 'src/issues/reply.ts', 'src/adapters/connectors/first/host.ts', 'src/outside-text/post-gate.ts', 'tools/ci/run.ts'],
    },
  ];
  for (const { name, may, mayNot } of ways) {
    it(`holds ${name} to the files that need it`, () => {
      for (const path of may) {
        assert.deepEqual(found(file(path, `${name}(text);`)), [], path);
      }
      for (const path of mayNot) {
        assert.deepEqual(found(file(path, `${name}(text);`)), [`1 post-text-reach ${name}`], path);
      }
    });
  }

  it('takes the type of a gate, which any command is handed', () => {
    assert.deepEqual(found(file('src/cli/run.ts', `const gate: ${['Post', 'Gate'].join('')} = given;`)), []);
  });
});

describe('boundaryFindings: what could send a text out unchecked', () => {
  /** What the rule finds alone: an adapter's or the core's import of another folder is another rule's. */
  const sends = (path: string, ...lines: readonly string[]): string[] =>
    boundaryFindings([file(path, ...lines)])
      .filter(({ rule }) => rule === 'unchecked-send')
      .map(({ line, detail }) => `${line} ${detail}`);

  it('finds a fetch, a network module, a webhook post, a chat port and a writing method, in a command and in a host adapter', () => {
    const lines = [
      'const answer = await fetch(url);',
      'const send = globalThis.fetch;',
      "import { request } from 'node:https';",
      "const net = await import('net');",
      "import 'undici';",
      'await runtime.webhook.post(url, text);',
      'const chat: ChatPort = ports.first;',
      "await http.send({ method: 'PATCH', url });",
    ];
    for (const path of ['src/cli/commands/notify.ts', 'src/adapters/hosts/first/index.ts']) {
      assert.deepEqual(
        sends(path, ...lines),
        ['1 fetch(', '2 globalThis.fetch', "3 from 'node:https'", "4 import('net'", "5 import 'undici'", '6 webhook.post(', '7 ChatPort', "8 method: 'PATCH'"],
        path,
      );
    }
  });

  it("passes over git's fetch, a reading request and a longer word", () => {
    assert.deepEqual(sends('src/merge/git.ts', '  fetch(dir: string): Promise<void>;', 'await git.fetch(dir);', 'refetch(url);', "const asked = { method: 'GET' };", "import { ChatPorts } from './ports.ts';", "import { net } from './net.ts';"), []);
  });

  it('lets each listed file send its own way, and no other way', () => {
    assert.deepEqual(sends('src/core/http.ts', 'await fetch(url);', "method: 'POST'", 'webhook.post(url, text);'), ['3 webhook.post(']);
    assert.deepEqual(sends('src/cli/commands/exec.ts', 'await runtime.webhook.post(url, text);', 'await fetch(url);'), ['2 fetch(']);
    assert.deepEqual(sends('src/chat/service.ts', 'readonly chat: ChatPort;', "method: 'POST'"), ["2 method: 'POST'"]);
    assert.deepEqual(sends('src/serve/node-listener.ts', "import { createServer } from 'node:http';", 'await fetch(url);', 'const chat: ChatPort = first;'), ['3 ChatPort']);
  });

  it('lets a connector write through the client it is given and be a chat, but open no connection of its own', () => {
    assert.deepEqual(sends('src/adapters/connectors/first/client.ts', "method: 'PUT'", 'const chat: ChatPort = first;', 'await fetch(url);', "import { connect } from 'node:tls';"), ['3 fetch(', "4 from 'node:tls'"]);
  });

  it('reads no spec, fake or file outside src: none of them sends for a team', () => {
    for (const path of ['src/cli/run.test.ts', 'src/testing/fake-http.ts', 'tools/ci/run.ts']) {
      assert.deepEqual(sends(path, 'await fetch(url);', "import { request } from 'node:http';", "method: 'POST'"), [], path);
    }
  });
});

describe('boundaryCounts', () => {
  it('counts the findings of each rule, in the rules order', () => {
    const findings = boundaryFindings([file('src/core/run.ts', "import { b } from '../cli/b.ts';", 'const jiraKey = 1;', 'const grokKey = 2;'), file('src/adapters/hosts/first/index.ts', "import { isRecord } from '../../../core/guards.ts';")]);
    assert.deepEqual(boundaryCounts(findings), [
      '1 imports from src/core into another src folder',
      '0 imports of an adapter by shipped code outside src/adapters and src/composition',
      '1 imports by an adapter beyond its own folder and the plugin API',
      '0 imports of src/testing by shipped code of src',
      '2 lines naming a tool outside src/adapters and src/composition',
      '0 lines opening an outside text beyond the gateway',
      '0 names of what makes, gates or opens a checked post beyond its gate and what sends one',
      '0 ways to send a text out in shipped code of src not listed as a sender',
    ]);
  });

  it('gives every rule a line when nothing is found', () => {
    assert.deepEqual(boundaryCounts([]), BOUNDARY_RULES.map((rule) => `0 ${rule.title}`));
  });
});

describe('ruleCounts', () => {
  it('maps each rule id to its count, every rule listed, in the rules order', () => {
    const findings = boundaryFindings([file('src/core/run.ts', "import { b } from '../cli/b.ts';", 'const jiraKey = 1;', 'const grokKey = 2;')]);
    assert.deepEqual([...ruleCounts(findings)], [
      ['core-imports', 1],
      ['adapter-reach', 0],
      ['adapter-imports', 0],
      ['fakes-reach', 0],
      ['tool-names', 2],
      ['outside-text-reach', 0],
      ['post-text-reach', 0],
      ['unchecked-send', 0],
    ]);
  });
});

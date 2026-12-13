import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nodeStepProblem, readNodeStep } from './hand-step-modules.ts';

/** The refusals readNodeStep gives `text`, one per load it cannot pass. */
function refusalsOf(text: string): readonly string[] {
  return readNodeStep(text).refused;
}

describe('readNodeStep: C1, only node: built-ins, each by a literal (T5149, T6909 verdict)', () => {
  it('passes a file that loads only node: built-ins, in every import and require form', () => {
    const text = [
      "import { readFile } from 'node:fs/promises';",
      'import * as path from "node:path";',
      "import 'node:process';",
      "export { join } from 'node:path';",
      "const os = await import('node:os');",
      "const { createHash } = require('node:crypto');",
      "const where = require.resolve('node:util');",
      "const url = import.meta.resolve('node:url');",
      'if (require.main === module) { console.log(path.sep, os.EOL, createHash, readFile, where, url); }',
    ].join('\n');
    assert.deepEqual(readNodeStep(text), { refused: [], notes: [] });
  });

  it('refuses each specifier that is not a node: built-in, naming what it reaches', () => {
    const rows: [string, string][] = [
      ["import x from './helper.mjs';", "line 1: './helper.mjs' is a path to another file"],
      ["import x from '/opt/helper.mjs';", "line 1: '/opt/helper.mjs' is a path to another file"],
      ["import x from 'C:/steps/helper.mjs';", "line 1: 'C:/steps/helper.mjs' is a path to another file"],
      ["import x from 'file:///opt/helper.mjs';", "line 1: 'file:///opt/helper.mjs' is a URL"],
      ["import x from '#helper';", "line 1: '#helper' is a name a package.json's imports map resolves"],
      ["import x from 'data:text/javascript,export default 1';", "line 1: 'data:text/javascript,export default 1' is a URL"],
      ["const pg = require('pg');", "line 1: 'pg' is a bare name, a package or a built-in written without node:"],
      ["import fs from 'fs';", "line 1: 'fs' is a bare name, a package or a built-in written without node:"],
      ["export * from '../lib.mjs';", "line 1: '../lib.mjs' is a path to another file"],
      ["import 'node:\\u0066s';", "line 1: 'node:\\u0066s' is spelled with an escape"],
    ];
    for (const [text, refusal] of rows) {
      assert.deepEqual(refusalsOf(text), [refusal], text);
    }
  });
});

describe('readNodeStep: C2, a load whose argument is not one literal alone is refused', () => {
  it('refuses import(x), a joined require, a template and an aliased require', () => {
    const rows: [string, string][] = [
      ['const name = "node:fs";\nawait import(name);', "line 2: import(...) takes something other than one 'node:...' string alone"],
      ["require('node:' + 'fs');", "line 1: require(...) takes something other than one 'node:...' string alone"],
      ['require(`node:fs`);', "line 1: require(...) takes something other than one 'node:...' string alone"],
      ['import.meta.resolve(where);', "line 1: import.meta.resolve(...) takes something other than one 'node:...' string alone"],
      ['const load = require;\nload("./x.js");', "line 1: require is used other than called with one 'node:...' string"],
      ["module.require(name);", "line 1: require(...) takes something other than one 'node:...' string alone"],
    ];
    for (const [text, refusal] of rows) {
      assert.deepEqual(refusalsOf(text), [refusal], text);
    }
  });

  it('reads code apart from comments and strings: a commented import is skipped, the real relative one after it refused', () => {
    const text = "// import x from 'node:fs';\n/* import y from 'node:os'; */\nimport z from './z.mjs';\nconsole.log(\"import w from './w.mjs'\");";
    assert.deepEqual(refusalsOf(text), ["line 3: './z.mjs' is a path to another file"]);
  });

  it('reads a template literal and a regex as text, never as code', () => {
    const text = "const note = `require('./x') ${'node:fs'.length}`;\nconst re = /import '\\.\\/y'/u;\nimport 'node:fs';";
    assert.deepEqual(readNodeStep(text), { refused: [], notes: [] });
  });

  it('refuses a file it cannot read apart, and a name spelled with a \\u escape', () => {
    assert.deepEqual(refusalsOf("import x from 'node:fs\nimport y from './y.mjs';"), [
      'line 1: a string is not closed on its line, so its code cannot be told from its strings and comments',
    ]);
    assert.deepEqual(refusalsOf("/* open\nimport x from './x.mjs';"), [
      'line 1: a block comment is not closed, so its code cannot be told from its strings and comments',
    ]);
    assert.deepEqual(refusalsOf("const r = \\u0072equire;\nr('./x');"), [
      'line 1: a name spelled with a \\u escape, which hides what it calls, so its code cannot be told from its strings and comments',
    ]);
  });
});

describe('readNodeStep: C3, run-other-code uses are noted for the reviewer, never refused', () => {
  it('notes node:child_process, eval and new Function, and passes the file', () => {
    const text = "import { execFileSync } from 'node:child_process';\nexecFileSync('psql', ['-c', 'select 1']);\neval('1');\nconst f = new Function('return 1');";
    assert.deepEqual(readNodeStep(text), {
      refused: [],
      notes: ['line 1: node:child_process starts other programs', 'line 3: eval runs code from a string', 'line 4: Function builds a function from a string'],
    });
  });

  it('notes createRequire on its call, and node:module on its import', () => {
    const text = "import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);";
    assert.deepEqual(readNodeStep(text).notes, [
      'line 1: node:module can load files the pin does not cover (createRequire, register)',
      'line 2: createRequire makes a require that can load any file',
    ]);
  });
});

describe('nodeStepProblem', () => {
  it('passes a step with no refusal, and names each refusal and the route instead', () => {
    assert.equal(nodeStepProblem('/w/load.mjs', { refused: [], notes: ['line 1: eval runs code from a string'] }), undefined);
    const problem = nodeStepProblem('/w/load.mjs', readNodeStep("import pg from 'pg';"));
    assert.equal(
      problem,
      "/w/load.mjs is not one self-contained file: line 1: 'pg' is a bare name, a package or a built-in written without node:. " +
        "A Node hand step loads only node: built-ins, each named by a literal 'node:...' string, so the audited file is all " +
        'that runs; a step that needs a package or another file runs from a repository with its own lockfile, through teamrig queue, not as a hand step',
    );
  });
});

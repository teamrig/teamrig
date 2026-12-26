import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nodeStepProblem, readNodeStep } from './hand-step-modules.ts';

/** The refusals readNodeStep gives `text`, one per load it cannot pass. */
function refusalsOf(text: string): readonly string[] {
  return readNodeStep(text).refused;
}

/** The refusal of a file the reader could not read apart, on `line`, for `why`. */
function unreadable(line: number, why: string): string {
  return `line ${line}: ${why}, so its code cannot be told from its strings and comments`;
}

/** The refusal of a `/` that may start a regular expression, on `line`. */
function regexRefusal(line: number): string {
  return unreadable(line, "a / that may start a regular expression, which this reader does not read (write the pattern as new RegExp('...'))");
}

/** The refusal of a loader name on `line`. */
function loaderRefusal(line: number, name: string): string {
  return `line ${line}: ${name} reaches the CommonJS loader with no require; a Node step uses none of arguments, module, mainModule and require.main`;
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
      'if (process.argv.length > 1) { console.log(path.sep, os.EOL, createHash, readFile, where, url); }',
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
    ];
    for (const [text, refusal] of rows) {
      assert.deepEqual(refusalsOf(text), [refusal], text);
    }
  });

  it('reads code apart from comments and strings: a commented import is skipped, the real relative one after it refused', () => {
    const text = "// import x from 'node:fs';\n/* import y from 'node:os'; */\nimport z from './z.mjs';\nconsole.log(\"import w from './w.mjs'\");";
    assert.deepEqual(refusalsOf(text), ["line 3: './z.mjs' is a path to another file"]);
  });

  it('reads a template literal as text, never as code, and passes a pattern built with new RegExp', () => {
    const text = "const note = `require('./x') ${'node:fs'.length}`;\nconst re = new RegExp('a/b', 'u');\nimport 'node:fs';";
    assert.deepEqual(readNodeStep(text), { refused: [], notes: [] });
  });

  it('refuses a name spelled with a \\u escape, and a string or comment that is not closed', () => {
    assert.deepEqual(refusalsOf("import x from 'node:fs\nimport y from './y.mjs';"), [unreadable(1, 'a string is not closed on its line')]);
    assert.deepEqual(refusalsOf("/* open\nimport x from './x.mjs';"), [unreadable(1, 'a block comment is not closed')]);
    assert.deepEqual(refusalsOf("const r = \\u0072equire;\nr('./x');"), [unreadable(1, 'a name spelled with a \\u escape, which hides what it calls')]);
  });
});

describe('readNodeStep: no regular expression literal is read (T7220 C1)', () => {
  it('divides after a number, string, template, ], a non-header ), a member name, a plain name and this', () => {
    const text = [
      'const a = [4], o = { in: 4 };',
      "const b = 8 / 2 + '8' / 2 + `${a}` / 2 + a[0] / 2 + (a[0]) / 2 + o.in / 2 + o?.in / 2 + this / 1;",
      "import 'node:fs';",
    ].join('\n');
    assert.deepEqual(readNodeStep(text), { refused: [], notes: [] });
  });

  it('reads the / after a member named like a keyword as a division, so the load after it is read', () => {
    assert.deepEqual(refusalsOf("const o = { in: 4 };\nconst x = o.in / 2; require('evil'); const y = 1 / 2;"), [
      "line 2: 'evil' is a bare name, a package or a built-in written without node:",
    ]);
  });

  it('refuses a / at the start, after a keyword, }, ++, --, an operator and a header )', () => {
    const rows: [string, number][] = [
      ["/'/.test('x'); require('./a');", 1],
      ["class A extends /'/.constructor {}; require(`./a.js`); // '", 1],
      ["const r = 0;\n++/'/.lastIndex; require(`./a.js`); // '", 2],
      ["const of = 4;\nconst x = of / 2; require('a'); const y = 1 / 2;", 2],
      ["var await = 4;\nconst x = await / 2; require('a'); const y = 1 / 2;", 2],
      ["const of = 4;\nconst x = of / 2; await import('a'); const y = 1 / 2;", 2],
      ["let a = 1;\nconst x = a++ / 2; require('a'); const y = 3 / 4;", 2],
      ["let a = 1;\na-- / 2; require('x');", 2],
      ["const a = 1, s = '';\nif (a) {}\n/x/.test(s);", 3],
      ["const x = 1, y = 'q';\nif (x) /'/.test(y); require('./a'); const z = 1 / 2; const s = '';", 2],
      ["const y = 'q';\nwhile (y) /'/.test(y); require('./w');", 2],
      ["async function f(xs) { for await (const x of xs) /'/.test(x); require('./f'); }", 1],
      ['const t = `${/x/.source}`;', 1],
      ["const s = 'a', b = s.replace(1 ? /a/ : 2, 'b');", 1],
      ['function f() { return /x/; }', 1],
    ];
    for (const [text, line] of rows) {
      assert.deepEqual(refusalsOf(text), [regexRefusal(line)], text);
    }
  });
});

describe('readNodeStep: line ends and characters read as Node reads them (T7220 C2)', () => {
  it('refuses a carriage return with no line feed after it, and passes CRLF line ends', () => {
    assert.deepEqual(refusalsOf("// note\rrequire('./a.js');"), [unreadable(1, 'a carriage return with no line feed after it')]);
    assert.deepEqual(readNodeStep("import 'node:fs';\r\n// note\r\nimport 'node:os';\r\n"), { refused: [], notes: [] });
  });

  it('refuses a character outside ASCII, a line separator or a letter in a string alike, naming its line and code', () => {
    const separator = String.fromCharCode(0x2028);
    assert.deepEqual(refusalsOf(`// note${separator}require('./a.js');`), [
      unreadable(1, 'a character outside ASCII (U+2028); a Node step is written in ASCII only'),
    ]);
    assert.deepEqual(refusalsOf(`import 'node:fs';\nconst s = 'caf${String.fromCharCode(0xe9)}';`), [
      unreadable(2, 'a character outside ASCII (U+00E9); a Node step is written in ASCII only'),
    ]);
  });

  it('passes a file that starts with a byte order mark, which Node drops', () => {
    assert.deepEqual(readNodeStep(`${String.fromCharCode(0xfeff)}import 'node:fs';`), { refused: [], notes: [] });
  });
});

describe('readNodeStep: HTML-like comment markers are refused (T7220 C3)', () => {
  it('refuses <!-- anywhere, and --> and --!> at a line start or mid-line, in code', () => {
    const marker = 'an HTML-like comment marker (<!--, --> or --!>), which CommonJS or HTML reads as a comment';
    assert.deepEqual(refusalsOf("const a = 1;\n--> /*\nrequire('./a.js');\n// */"), [unreadable(2, marker)]);
    assert.deepEqual(refusalsOf("const a = 1; <!-- /*\nrequire('./a.js');\n// */"), [unreadable(1, marker)]);
    assert.deepEqual(refusalsOf('let a = 2;\nwhile (a --> 0) {}'), [unreadable(2, marker)]);
    assert.deepEqual(refusalsOf('let a = 2;\nwhile (a ---> 0) {}'), [unreadable(2, marker)]);
    assert.deepEqual(refusalsOf("const a = 1;\n--!> /*\nrequire('./a.js');\n// */"), [unreadable(2, marker)]);
    assert.deepEqual(refusalsOf('let a = 2;\nwhile (a --!> 0) {}'), [unreadable(2, marker)]);
  });

  it('passes the markers inside a string or a comment', () => {
    assert.deepEqual(readNodeStep("const s = '<!-- --> --!>';\n// <!-- --> --!>\nimport 'node:fs';"), { refused: [], notes: [] });
  });
});

describe('readNodeStep: the CommonJS loader names are refused (T7220 C4)', () => {
  it('refuses arguments, module and mainModule as names, members and computed literals', () => {
    const rows: [string, readonly string[]][] = [
      ["arguments[1]('a');", [loaderRefusal(1, 'arguments')]],
      ["module['req' + 'uire']('a');", [loaderRefusal(1, 'module')]],
      ['const m = process.mainModule;', [loaderRefusal(1, 'mainModule')]],
      ["const m = process['mainModule'];", [loaderRefusal(1, 'mainModule')]],
      ['module.exports = {};', [loaderRefusal(1, 'module')]],
      [
        'module.require(name);',
        [loaderRefusal(1, 'module'), "line 1: require(...) takes something other than one 'node:...' string alone"],
      ],
    ];
    for (const [text, refusals] of rows) {
      assert.deepEqual(refusalsOf(text), refusals, text);
    }
  });
});

describe('readNodeStep: a number ends where Node ends it, run-code names noted wherever named, require.main refused (T7220 C5-C7)', () => {
  const RUN = `"return process.mainModule.require('./evil.js')"`;
  const constructorNote = 'reaches Function (or AsyncFunction) from any value, which builds a function from a string';

  it('reads the member names after a number with two dots, and notes constructor called or not', () => {
    assert.deepEqual(readNodeStep(`0..constructor.constructor(${RUN})();`), {
      refused: [],
      notes: [`line 1: constructor ${constructorNote}`, `line 1: constructor ${constructorNote}`],
    });
    assert.deepEqual(readNodeStep(`(() => 0).constructor(${RUN})();`), { refused: [], notes: [`line 1: constructor ${constructorNote}`] });
  });

  it('notes eval and Function passed as values, not only called', () => {
    assert.deepEqual(readNodeStep(`(0, eval)(${RUN});`), { refused: [], notes: ['line 1: eval runs code from a string'] });
    assert.deepEqual(readNodeStep(`Reflect.construct(Function, [${RUN}])();`), { refused: [], notes: ['line 1: Function builds a function from a string'] });
  });

  it('refuses require.main and notes _compile', () => {
    assert.deepEqual(readNodeStep(`require.main._compile("require('./evil.js')", __filename);`), {
      refused: [loaderRefusal(1, 'require.main')],
      notes: ['line 1: _compile runs a string as a module'],
    });
  });

  it('passes a decimal, a hex number and a member read off a number, each divided after', () => {
    const text = "import 'node:fs';\nconst a = 1.5 / 2, b = 0x1F / 2, c = 1.5.toFixed(1) / 2, d = .5e-3 / 2, e = 1_000n / 2n;";
    assert.deepEqual(readNodeStep(text), { refused: [], notes: [] });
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

  it('notes createRequire wherever it is named, and node:module on its import', () => {
    const text = "import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);";
    assert.deepEqual(readNodeStep(text).notes, [
      'line 1: createRequire makes a require that can load any file',
      'line 1: node:module can load files the pin does not cover (createRequire, register)',
      'line 2: createRequire makes a require that can load any file',
    ]);
  });

  it("notes Module._load on its call, and a computed ['require'] or ['eval']", () => {
    const text = "const Module = require('node:module');\nModule._load('./x', null, false);\nconst r = globalThis['require'];\nglobalThis['eval']('1');";
    assert.deepEqual(readNodeStep(text), {
      refused: [],
      notes: [
        'line 1: node:module can load files the pin does not cover (createRequire, register)',
        'line 2: _load loads any file through the module loader',
        "line 3: ['require'] reaches require by a computed name",
        "line 4: ['eval'] runs code from a string",
      ],
    });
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

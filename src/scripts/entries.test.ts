import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { FakeScripts } from '../testing/fake-scripts.ts';
import { scriptsRunBy } from './entries.ts';

/** Each script `line` starts, read in `dialect` from C:/w, as `word -> path: text`, separators as `/`. */
function scriptsOf(line: string, scripts: FakeScripts, dialect: ShellDialect = 'bash'): string[] {
  const runs = runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect });
  return scriptsRunBy(runs, scripts, 'C:/u').map((script) => `${script.word.text} -> ${script.path.replaceAll('\\', '/')}: ${script.text}`);
}

describe('scriptsRunBy (T813)', () => {
  it('gives each script a line starts with the path it was read from and its text', () => {
    const scripts = new FakeScripts({ 'C:/w/x.js': 'one', 'C:/w/tools/y.py': 'two', 'C:/w/z.ps1': 'three' });
    assert.deepEqual(scriptsOf('node x.js && python tools/y.py', scripts), ['x.js -> C:/w/x.js: one', 'tools/y.py -> C:/w/tools/y.py: two']);
    assert.deepEqual(scriptsOf('pwsh -File z.ps1', scripts, 'powershell'), ['z.ps1 -> C:/w/z.ps1: three']);
  });

  it('reads a script from the folder the line moves to', () => {
    const scripts = new FakeScripts({ 'C:/w/sub/x.js': 'one' });
    assert.deepEqual(scriptsOf('cd sub && node x.js', scripts), ['x.js -> C:/w/sub/x.js: one']);
  });

  it('takes a program file with no extension only when it starts with a #! line', () => {
    const scripts = new FakeScripts({ 'C:/w/run': '#!/bin/sh\necho hi', 'C:/w/tool': 'MZ binary' });
    assert.deepEqual(scriptsOf('./run', scripts), ['./run -> C:/w/run: #!/bin/sh\necho hi']);
    assert.deepEqual(scriptsOf('./tool', scripts), []);
  });

  it('reads nothing for a word only known when the line runs, or a path off this host', () => {
    const scripts = new FakeScripts({ 'C:/w/x.js': 'one' });
    assert.deepEqual(scriptsOf('node "$SCRIPT"', scripts), []);
    assert.deepEqual(scriptsOf('node //host/share/x.js', scripts), []);
    assert.deepEqual(scripts.reads, []);
  });

  it('leaves out a script the reader cannot read', () => {
    assert.deepEqual(scriptsOf('node missing.js', new FakeScripts()), []);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import { codexConfigEffort, codexEffortOf } from './config-effort.ts';

describe("Codex CLI's config effort", () => {
  it('reads the root model_reasoning_effort, quoted either way, and none from a table or a file without it', () => {
    assert.equal(codexEffortOf('model = "m"\nmodel_reasoning_effort = "high" # mine\n'), 'high');
    assert.equal(codexEffortOf("model_reasoning_effort = 'low'\n"), 'low');
    assert.equal(codexEffortOf('[profiles.fast]\nmodel_reasoning_effort = "low"\n'), undefined);
    assert.equal(codexEffortOf('model = "m"\n'), undefined);
  });

  it('reads a root effort it cannot read as its text as written, which equals no effort a start passes', () => {
    assert.equal(codexEffortOf('model_reasoning_effort = "hi\\u0067h"\n'), '"hi\\u0067h"');
  });

  it("names the person's config.toml in Codex's folder, CODEX_HOME when set, and each project config.toml up from the start folder", () => {
    const named = codexConfigEffort({}, 'linux');
    assert.equal(named.ownFile('/u'), posix.join('/u', '.codex', 'config.toml'));
    assert.deepEqual(named.overFiles('/work/app', '/u'), ['/work/app/.codex/config.toml', '/work/.codex/config.toml', '/.codex/config.toml']);
    const moved = codexConfigEffort({ CODEX_HOME: 'D:\\codex' }, 'win32');
    assert.equal(moved.ownFile('C:\\Users\\me'), win32.join('D:\\codex', 'config.toml'));
  });

  it("leaves the person's own folder out of the project files, as it is the file read first", () => {
    assert.deepEqual(codexConfigEffort({}, 'linux').overFiles('/u', '/u'), ['/.codex/config.toml']);
  });
});

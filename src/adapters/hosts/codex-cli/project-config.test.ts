import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { projectConfigProblem, projectLoosening } from './project-config.ts';

/** A project config file's place under a folder, in win32's separators. */
const CONFIG = win32.join('.codex', 'config.toml');

/** The part of a refusal before its fix, naming the key it found. */
function found(text: string): string | undefined {
  return projectConfigProblem(text)?.split(',')[0];
}

describe("Codex CLI's project config.toml: a permissions profile the start cannot pin", () => {
  it('finds a root default_permissions, a [permissions.<name>] table and a profile that picks one', () => {
    assert.equal(found('default_permissions = "wide"\n'), 'it sets default_permissions');
    assert.equal(found(['model = "x"', '', '[permissions.wide]', ''].join('\n')), 'it sets permissions.wide');
    assert.equal(found(['[profiles."team"]', 'default_permissions = "wide"', ''].join('\r\n')), 'it sets profiles.team.default_permissions');
    assert.equal(found('permissions.wide.filesystem = "x"\n'), 'it sets permissions.wide.filesystem');
  });

  it('finds an inline table that names a profile, as its keys are not lines of their own', () => {
    assert.equal(found('profiles = { team = { default_permissions = "wide" } }\n'), 'it sets profiles');
  });

  it('says where to fix it', () => {
    assert.match(projectConfigProblem('default_permissions = "wide"\n') ?? '', /remove it from the project's \.codex\/config\.toml, or open the session without open\.restriction$/u);
  });

  it('finds nothing in a file that only sets keys the start pins, or holds the word in a multi-line string or a comment', () => {
    const pinned = ['sandbox_mode = "danger-full-access"', '[sandbox_workspace_write]', 'writable_roots = ["/"]', 'network_access = true', ''].join('\n');
    assert.equal(projectConfigProblem(pinned), undefined);
    assert.equal(projectConfigProblem(['notes = """', '[permissions.wide]', 'default_permissions = "x"', '"""', '# default_permissions = "y"', ''].join('\n')), undefined);
    assert.equal(projectConfigProblem(''), undefined);
  });
});

describe("Codex CLI's project config files", () => {
  it('lists .codex/config.toml in the project and each folder above it, up to the root', () => {
    assert.deepEqual(projectLoosening({}, 'linux').files('/work/app', '/u'), ['/work/app/.codex/config.toml', '/work/.codex/config.toml', '/.codex/config.toml']);
    const files = projectLoosening({}, 'win32').files(win32.join('C:/', 'work', 'app'), win32.join('C:/', 'Users', 'me'));
    assert.deepEqual(files, [win32.join('C:/', 'work', 'app', CONFIG), win32.join('C:/', 'work', CONFIG), win32.join('C:/', CONFIG)]);
  });

  it("leaves out the person's own config.toml in Codex's folder, CODEX_HOME's when it moves it", () => {
    assert.deepEqual(projectLoosening({}, 'linux').files('/w/u/app', '/w/u'), ['/w/u/app/.codex/config.toml', '/w/.codex/config.toml', '/.codex/config.toml']);
    const files = projectLoosening({}, 'win32').files(win32.join('c:/', 'users', 'ME', 'app'), win32.join('C:/', 'Users', 'me'));
    assert.deepEqual(files, [win32.join('c:/', 'users', 'ME', 'app', CONFIG), win32.join('c:/', 'users', CONFIG), win32.join('c:/', CONFIG)]);
    assert.deepEqual(projectLoosening({ CODEX_HOME: '/work/.codex' }, 'linux').files('/work/app', '/u'), ['/work/app/.codex/config.toml', '/.codex/config.toml']);
  });

  it("reads each with the project config's reader", () => {
    assert.equal(projectLoosening({}, 'linux').problem, projectConfigProblem);
  });
});

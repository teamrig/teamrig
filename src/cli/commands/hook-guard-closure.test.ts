import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadClosure } from '../../testing/load-closure.ts';

const COMMANDS = fileURLToPath(new URL('.', import.meta.url));

/** The module of each guard a host runs alone as `hook <guard>`, and of each member `hook guards` may name. */
const GUARD_MODULES = [
  'hook-push-guard.ts',
  'hook-package-guard.ts',
  'hook-secret-guard.ts',
  'hook-db-write-guard.ts',
  'hook-exec-guard.ts',
  'hook-pass-record-guard.ts',
  'hook-install-guard.ts',
  'hook-service-role-guard.ts',
];
const SET_ONLY_MODULES = ['hook-picker-guard.ts', 'hook-readonly-allow.ts', 'hook-route-allow.ts', 'hook-sandbox-writer.ts'];

/**
 * The most files one guard's start may load. hook.ts, which every guard once ran through, loads near 700; each guard
 * alone loads 140 to 190 (12-09). A guard past this has pulled in a lifecycle hook's or a command's graph again.
 */
const GUARD_CEILING = 250;

function loadsOf(module: string): readonly string[] {
  return loadClosure(`${COMMANDS}${module}`, COMMANDS, (file) => readFileSync(file, 'utf8'));
}

describe('what a guard hook loads at its start (T6807)', () => {
  for (const module of GUARD_MODULES) {
    it(`${module} loads neither hook.ts, the set nor another guard, and stays under ${GUARD_CEILING} files`, () => {
      const loads = loadsOf(module);
      const others = ['hook.ts', 'hook-guard-set.ts', ...GUARD_MODULES, ...SET_ONLY_MODULES].filter((other) => other !== module);
      assert.deepEqual(loads.filter((file) => others.includes(file)), []);
      assert.ok(loads.length <= GUARD_CEILING, `${module} loads ${loads.length} files`);
    });
  }

  it('the CLI start a guard thread loads (node-main.ts) loads no conformance kit and no command but the merge and queue argument readers', () => {
    const loads = loadsOf('../node-main.ts');
    assert.deepEqual(loads.filter((file) => file.endsWith('composition/terminal-kit.ts') || file.endsWith('conformance/index.ts')), []);
    assert.deepEqual(loads.filter((file) => !file.startsWith('../')), ['merge-args.ts', 'queue-args.ts']);
    assert.ok(loads.length <= GUARD_CEILING, `node-main.ts loads ${loads.length} files`);
  });

  it('the CLI start loads the git hooks port only at its first use (no guard reads it)', () => {
    assert.deepEqual(loadsOf('../node-main.ts').filter((file) => file.endsWith('git-hooks/hooks-place.ts')), []);
  });

  it(`hook-tool-end.ts loads neither hook.ts, the wake hook, the inbox command nor a guard but the picker's tab check, and stays under ${GUARD_CEILING} files`, () => {
    const loads = loadsOf('hook-tool-end.ts');
    const banned = ['hook.ts', 'hook-wake.ts', 'inbox.ts', 'hook-guard-set.ts', ...GUARD_MODULES, 'hook-readonly-allow.ts', 'hook-route-allow.ts', 'hook-sandbox-writer.ts'];
    assert.deepEqual(loads.filter((file) => banned.includes(file)), []);
    assert.ok(loads.length <= GUARD_CEILING, `hook-tool-end.ts loads ${loads.length} files`);
  });

  it('hook-guard-set.ts loads no member until the set runs it, and no hook.ts', () => {
    const loads = loadsOf('hook-guard-set.ts');
    assert.deepEqual(loads.filter((file) => ['hook.ts', ...GUARD_MODULES, ...SET_ONLY_MODULES].includes(file)), []);
    assert.ok(loads.length <= GUARD_CEILING, `hook-guard-set.ts loads ${loads.length} files`);
  });
});

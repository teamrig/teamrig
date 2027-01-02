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
 * hook-tool-end.ts, which reads the team config through kit.ts, loads 241: 256 until the wake check's holds stood
 * apart from the budget's lines (T8036, 12-25).
 */
const GUARD_CEILING = 245;

/**
 * The most files node-main.ts may load: 250 before its few-command ports went behind a first-call import, 202 after
 * (T7036, 12-17), 186 since the task files' git reads stand apart from what gathers them (T8036, 12-25). A rise past
 * this has made a port only a few commands call load on every guard run again.
 */
const NODE_MAIN_CEILING = 190;

/**
 * The modules of the ports node-main.ts loads at their first call (composition/node-deferred-ports.ts, and serve's and
 * a browser sign-in's through cli/on-use-ports.ts), and the check of a chat port composition/chat-ports.ts loads as it
 * builds one, never at its start.
 */
const DEFERRED_PORT_MODULES = [
  'deploy/hooks.ts',
  'delivery/steps.ts',
  'kit/install-mark.ts',
  'restore/cli-on-path.ts',
  'overlay/installed.ts',
  'overlay/packages.ts',
  'composition/terminal-programs.ts',
  'composition/release-attestations.ts',
  'kit/kit-attestation.ts',
  'core/webhook.ts',
  'core/http.ts',
  'exec/runner.ts',
  'exec/binding.ts',
  'exec/runtime-pin.ts',
  'owner-proof/system.ts',
  'serve/node-ports.ts',
  'outside-text/held-chat.ts',
  'outside-text/held-port.ts',
  'sign-in-ports.ts',
  'core/node-callback-listener.ts',
  'core/sign-in-lock.ts',
  'core/loopback-callback.ts',
];

/**
 * What only the start of a burst needs. A guard reads the team's config through kit.ts, which asks the log for a rush
 * in force: that takes budget/burst-record.ts alone, never the week, the pace and the work readers (T8036).
 */
const BURST_START_MODULES = ['budget/burst.ts', 'budget/parts.ts', 'budget/pace.ts', 'budget/week.ts', 'budget/work.ts'];

/**
 * What writes the lines a session reads about its budget. The wake check at a tool call's end asks only whether the
 * budget holds the session, which budget/holds.ts answers from the pace's rules alone (T8036).
 */
const BUDGET_LINE_MODULES = ['budget/warn.ts', 'budget/burst-lines.ts', 'budget/burst.ts', 'budget/parts.ts', 'budget/week.ts', 'budget/work.ts', 'budget/cut.ts', 'budget/lift.ts'];

/**
 * The git reads node-main.ts binds, and what gathers a task's files with them: the few commands that do load that
 * themselves, with the delivery places it finds a team's repositories by (T8036).
 */
const TASK_FILES_MODULES = ['overlap/task-files-git.ts', 'overlap/task-files.ts', 'delivery/places.ts'];

/**
 * What writes a team import. The install guard refuses a session's write to the import's record and staging folder,
 * whose names team-move/import-places.ts holds alone (T8036).
 */
const TEAM_IMPORT_MODULES = ['team-move/import-writes.ts', 'team-move/import-apply.ts', 'setup/team-detach.ts', 'setup/backup.ts'];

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

  for (const module of [...GUARD_MODULES, ...SET_ONLY_MODULES, 'hook-guard-set.ts', '../node-main.ts']) {
    it(`${module} loads the burst records without what a burst's start is judged by (T8036)`, () => {
      assert.deepEqual(loadsOf(module).filter((file) => BURST_START_MODULES.some((start) => file.endsWith(`/${start}`))), []);
    });
  }

  it('hook-install-guard.ts loads the names of the import places without the import that writes there (T8036)', () => {
    const loads = loadsOf('hook-install-guard.ts');
    assert.ok(loads.includes('../../team-move/import-places.ts'));
    assert.deepEqual(loads.filter((file) => TEAM_IMPORT_MODULES.some((module) => file.endsWith(`/${module}`))), []);
  });

  it('the CLI start a guard thread loads (node-main.ts) loads no conformance kit and no command but the merge and queue argument readers', () => {
    const loads = loadsOf('../node-main.ts');
    assert.deepEqual(loads.filter((file) => file.endsWith('composition/terminal-kit.ts') || file.endsWith('conformance/index.ts')), []);
    assert.deepEqual(loads.filter((file) => !file.startsWith('../')), ['merge-args.ts', 'queue-args.ts']);
    assert.ok(loads.length <= NODE_MAIN_CEILING, `node-main.ts loads ${loads.length} files`);
  });

  it('node-main.ts loads the module of no few-command port at its start (T7036)', () => {
    const loads = loadsOf('../node-main.ts');
    assert.deepEqual(loads.filter((file) => DEFERRED_PORT_MODULES.some((module) => file.endsWith(`/${module}`))), []);
  });

  it('node-main.ts loads the git reads of task files without what gathers them for a task (T8036)', () => {
    const loads = loadsOf('../node-main.ts');
    assert.deepEqual(loads.filter((file) => TASK_FILES_MODULES.some((module) => file.endsWith(`/${module}`))), ['../../overlap/task-files-git.ts']);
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

  it("hook-tool-end.ts loads the budget's holds without what writes its lines (T8036)", () => {
    const loads = loadsOf('hook-tool-end.ts');
    assert.ok(loads.includes('../../budget/holds.ts'));
    assert.deepEqual(loads.filter((file) => BUDGET_LINE_MODULES.some((module) => file.endsWith(`/${module}`))), []);
  });

  it('hook-guard-set.ts loads no member until the set runs it, and no hook.ts', () => {
    const loads = loadsOf('hook-guard-set.ts');
    assert.deepEqual(loads.filter((file) => ['hook.ts', ...GUARD_MODULES, ...SET_ONLY_MODULES].includes(file)), []);
    assert.ok(loads.length <= GUARD_CEILING, `hook-guard-set.ts loads ${loads.length} files`);
  });
});

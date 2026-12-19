import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import { isRecord, type HookLauncher, type JsonRecord, type UserHooksPlan } from '../../../plugin-api/index.ts';
import { antigravityUserHooks } from './user-hooks.ts';

const POSIX_HOME = posix.join('/', 'home', 'ada');
const WIN_HOME = win32.join('C:', 'Users', 'ada');
const ROOT = '/opt/teamrig';
const KIT_LAUNCHER = '/srv/ada/.teamrig/bin/teamrig.mjs';
const SPACED_POSIX_LAUNCHER = '/srv/my kit/.teamrig/bin/teamrig.mjs';
const WINDOWS_KIT_LAUNCHER = 'D:\\People\\ada b\\.teamrig\\bin\\teamrig.mjs';

function launcherAt(path: string): HookLauncher {
  return {
    path,
    entryFlag: '--launcher-entry',
    eventFlag: '--launcher-event',
    entries: new Map([
      ['dist/cli/main.js', 'main'],
      ['dist/cli/guard-main.js', 'guard-main'],
    ]),
  };
}

const SOURCE = {
  hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/cli/main.js', 'hook', 'stop'], timeout: 10 }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/cli/guard-main.js', 'hook', 'push-guard'], timeout: 15 }] }],
    PreCompact: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/cli/main.js', 'hook', 'compact-hold'] }] }],
  },
};

function mergeOk(port: ReturnType<typeof antigravityUserHooks>, current: JsonRecord, source: unknown, launcherPath: string): UserHooksPlan {
  const answer = port.merge(current, source, ROOT, launcherAt(launcherPath));
  assert.equal(answer.ok, true, answer.ok ? '' : answer.problem);
  return answer.ok ? answer.value : { file: undefined, counts: { inserted: 0, unchanged: 0, changed: 0, removed: 0 }, skipped: [] };
}

function written(plan: UserHooksPlan): JsonRecord {
  assert.ok(plan.file !== undefined, 'expected a file to write');
  return plan.file;
}

describe('antigravityUserHooks', () => {
  it('writes to ~/.gemini/config/hooks.json on POSIX and Windows and needs no configLines', () => {
    assert.equal(antigravityUserHooks('linux').file(POSIX_HOME), posix.join(POSIX_HOME, '.gemini', 'config', 'hooks.json'));
    assert.equal(antigravityUserHooks('win32').file(WIN_HOME), win32.join(WIN_HOME, '.gemini', 'config', 'hooks.json'));
    assert.deepEqual(antigravityUserHooks('linux').configLines, []);
    assert.deepEqual(antigravityUserHooks('win32').configLines, []);
  });

  it("asks for the files the team's other hosts read at session start, having no setting to name them (T6158)", () => {
    const hooks = antigravityUserHooks('linux');
    assert.equal(hooks.instructionsAtStart, true);
    assert.equal(hooks.instructionLines, undefined);
  });

  it('refuses a run that names no kit launcher and exposes kitLauncher so setup hooks checks the kit home first', () => {
    const port = antigravityUserHooks('linux');
    assert.ok(port.kitLauncher !== undefined);
    assert.deepEqual(port.merge({}, SOURCE, ROOT), {
      ok: false,
      problem: "teamrig's Antigravity hooks run from the kit launcher, and this run names none",
    });
  });

  it('inserts the teamrig group running the kit launcher with --host antigravity-cli --host-event, preserves other groups, and uses sh vs cmd quoting', () => {
    const posixPlan = mergeOk(
      antigravityUserHooks('linux'),
      { custom: { Stop: [{ type: 'command', command: 'echo mine', timeout: 5 }] } },
      SOURCE,
      SPACED_POSIX_LAUNCHER,
    );
    assert.deepEqual(posixPlan.counts, { inserted: 2, unchanged: 0, changed: 0, removed: 0 });
    const posixFile = written(posixPlan);
    assert.deepEqual(posixFile['custom'], { Stop: [{ type: 'command', command: 'echo mine', timeout: 5 }] });
    const teamrigPosix = posixFile['teamrig'];
    assert.ok(isRecord(teamrigPosix));
    const stopPosix = Array.isArray(teamrigPosix['Stop']) ? teamrigPosix['Stop'][0] : undefined;
    assert.ok(isRecord(stopPosix));
    assert.equal(
      stopPosix['command'],
      `node '${SPACED_POSIX_LAUNCHER}' --launcher-entry main --launcher-event Stop hook stop --host antigravity-cli --host-event Stop`,
    );
    assert.equal(posixPlan.skipped.length, 1);
    assert.match(posixPlan.skipped[0] ?? '', /^PreCompact:.*event agy lacks$/u);

    const winPlan = mergeOk(antigravityUserHooks('win32'), {}, SOURCE, WINDOWS_KIT_LAUNCHER);
    const teamrigWin = written(winPlan)['teamrig'];
    assert.ok(isRecord(teamrigWin));
    const stopWin = Array.isArray(teamrigWin['Stop']) ? teamrigWin['Stop'][0] : undefined;
    assert.ok(isRecord(stopWin));
    assert.equal(
      stopWin['command'],
      `node "${WINDOWS_KIT_LAUNCHER}" --launcher-entry main --launcher-event Stop hook stop --host antigravity-cli --host-event Stop`,
    );
  });

  it('returns file: undefined when the teamrig group is already up to date (POSIX and Windows)', () => {
    for (const [platform, launcherPath] of [
      ['linux', SPACED_POSIX_LAUNCHER],
      ['win32', WINDOWS_KIT_LAUNCHER],
    ] as const) {
      const port = antigravityUserHooks(platform);
      const first = written(mergeOk(port, {}, SOURCE, launcherPath));
      const second = mergeOk(port, first, SOURCE, launcherPath);
      assert.equal(second.file, undefined);
      assert.deepEqual(second.counts, { inserted: 0, unchanged: 2, changed: 0, removed: 0 });
    }
  });

  it('counts upgrading legacy plugin-folder lines to the kit launcher as changed (POSIX and Windows)', () => {
    const oldPosix: JsonRecord = {
      teamrig: {
        Stop: [{ type: 'command', command: 'node /opt/cache/0.522.0/dist/cli/main.js hook stop --host antigravity-cli --host-event Stop', timeout: 10 }],
        PreToolUse: [
          {
            matcher: 'run_command',
            hooks: [{ type: 'command', command: 'node /opt/cache/0.522.0/dist/cli/guard-main.js hook push-guard --host antigravity-cli --host-event PreToolUse', timeout: 15 }],
          },
        ],
      },
    };
    const posixUpgraded = mergeOk(antigravityUserHooks('linux'), oldPosix, SOURCE, KIT_LAUNCHER);
    assert.deepEqual(posixUpgraded.counts, { inserted: 0, unchanged: 0, changed: 2, removed: 0 });
    assert.doesNotMatch(JSON.stringify(written(posixUpgraded)), /0\.522\.0|dist\/cli/u);

    const oldWin: JsonRecord = {
      teamrig: {
        Stop: [{ type: 'command', command: 'node "C:\\my plugin/dist/cli/main.js" hook stop --host antigravity-cli --host-event Stop', timeout: 10 }],
        PreToolUse: [
          {
            matcher: 'run_command',
            hooks: [{ type: 'command', command: 'node "C:\\my plugin\\dist\\cli\\guard-main.js" hook push-guard --host antigravity-cli --host-event PreToolUse', timeout: 15 }],
          },
        ],
      },
    };
    const winUpgraded = mergeOk(antigravityUserHooks('win32'), oldWin, SOURCE, WINDOWS_KIT_LAUNCHER);
    assert.deepEqual(winUpgraded.counts, { inserted: 0, unchanged: 0, changed: 2, removed: 0 });
    assert.doesNotMatch(JSON.stringify(written(winUpgraded)), /my plugin|dist\/cli|dist\\cli/u);
  });

  it('counts changed and removed handlers on update and refuses a non-object teamrig group', () => {
    const port = antigravityUserHooks('linux');
    const bad = port.merge({ teamrig: ['not-an-object'] }, SOURCE, ROOT, launcherAt(KIT_LAUNCHER));
    assert.equal(bad.ok, false);
    const first = written(mergeOk(port, {}, SOURCE, KIT_LAUNCHER));
    const updatedSource = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/cli/main.js', 'hook', 'stop'], timeout: 20 }] }],
      },
    };
    const second = mergeOk(port, first, updatedSource, KIT_LAUNCHER);
    assert.deepEqual(second.counts, { inserted: 0, unchanged: 0, changed: 1, removed: 1 });
  });

  it("keeps the person's enabled: false on the teamrig group through an update, and says the guards are off (T5642)", () => {
    const port = antigravityUserHooks('linux');
    const first = written(mergeOk(port, {}, SOURCE, KIT_LAUNCHER));
    const group = first['teamrig'];
    assert.ok(isRecord(group));
    assert.equal('enabled' in group, false);
    const off = { ...first, teamrig: { ...group, enabled: false } };

    const moved = mergeOk(port, off, SOURCE, '/srv/next/.teamrig/bin/teamrig.mjs');
    assert.deepEqual(moved.counts, { inserted: 0, unchanged: 0, changed: 2, removed: 0 });
    const movedGroup = written(moved)['teamrig'];
    assert.ok(isRecord(movedGroup));
    assert.equal(movedGroup['enabled'], false);
    assert.match(moved.skipped[0] ?? '', /^every handler: the teamrig group is off \("enabled": false/u);

    const same = mergeOk(port, off, SOURCE, KIT_LAUNCHER);
    assert.equal(same.file, undefined);
    assert.match(same.skipped[0] ?? '', /group is off/u);
  });

  it('turns no group back on and tells no off line when the person left enabled true or unset', () => {
    const port = antigravityUserHooks('linux');
    const on = mergeOk(port, { teamrig: { enabled: true } }, SOURCE, KIT_LAUNCHER);
    const group = written(on)['teamrig'];
    assert.ok(isRecord(group));
    assert.equal('enabled' in group, false);
    assert.equal(on.skipped.some((line) => line.includes('group is off')), false);
  });

  it('notes after a write that the Antigravity App and IDE read the same hooks file and that updates leave the launcher lines alone', () => {
    const [first, second] = antigravityUserHooks('win32').afterWrite;
    assert.match(first ?? '', /App and IDE read this hooks file too/u);
    assert.match(second ?? '', /kit launcher.*update leaves them/u);
  });

  it('refuses an invalid launcher path, formats skipped matchers, and tolerates malformed entries or duplicate commands', () => {
    const port = antigravityUserHooks('win32');
    const badLauncher = port.merge({}, SOURCE, ROOT, launcherAt('relative/teamrig.mjs'));
    assert.equal(badLauncher.ok, false);

    const withSkippedMatcher = {
      hooks: {
        PreToolUse: [{ matcher: 'NotebookEdit', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/cli/main.js', 'hook', 'nb'] }] }],
      },
    };
    const skippedRes = mergeOk(port, {}, withSkippedMatcher, WINDOWS_KIT_LAUNCHER);
    assert.match(skippedRes.skipped[0] ?? '', /^PreToolUse \(NotebookEdit\):/u);

    const dupSource = {
      hooks: {
        Stop: [
          {
            hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/cli/main.js', 'hook', 'stop'], timeout: 10 }],
          },
        ],
      },
    };
    const malformedCurrent = {
      teamrig: {
        Stop: [
          'not-an-object',
          { hooks: [{ type: 'command' }] },
          { type: 'command', command: 'echo dup' },
          { type: 'command', command: 'echo dup' },
        ],
        InvalidEvent: 'not-an-array',
      },
    };
    const dupRes = mergeOk(antigravityUserHooks('linux'), malformedCurrent, dupSource, KIT_LAUNCHER);
    assert.deepEqual(dupRes.counts, { inserted: 1, unchanged: 0, changed: 0, removed: 2 });
  });
});

describe('antigravityUserHooks.kitLauncher.remove', () => {
  const port = antigravityUserHooks('linux');

  function removeOk(target: ReturnType<typeof antigravityUserHooks>, current: JsonRecord, launcherPath: string): UserHooksPlan {
    assert.ok(target.kitLauncher !== undefined);
    const answer = target.kitLauncher.remove(current, launcherAt(launcherPath));
    assert.equal(answer.ok, true, answer.ok ? '' : answer.problem);
    return answer.ok ? answer.value : { file: undefined, counts: { inserted: 0, unchanged: 0, changed: 0, removed: 0 }, skipped: [] };
  }

  it('takes out every teamrig handler running this launcher, removes the empty teamrig group, and keeps other groups', () => {
    const installed = written(mergeOk(port, { custom: { Stop: [{ type: 'command', command: 'echo mine', timeout: 5 }] } }, SOURCE, KIT_LAUNCHER));
    const plan = removeOk(port, installed, KIT_LAUNCHER);
    assert.deepEqual(plan.counts, { inserted: 0, unchanged: 0, changed: 0, removed: 2 });
    assert.deepEqual(plan.skipped, []);
    assert.deepEqual(written(plan), { custom: { Stop: [{ type: 'command', command: 'echo mine', timeout: 5 }] } });
  });

  it('drops the teamrig group even when enabled: false was set if no handlers remain', () => {
    const installed = written(mergeOk(port, { teamrig: { enabled: false } }, SOURCE, KIT_LAUNCHER));
    const plan = removeOk(port, installed, KIT_LAUNCHER);
    assert.deepEqual(plan.counts, { inserted: 0, unchanged: 0, changed: 0, removed: 2 });
    assert.deepEqual(written(plan), {});
  });

  it("leaves another kit home's lines untouched: a scratch home's uninstall never strips the real one's (T6321)", () => {
    const real = written(mergeOk(port, {}, SOURCE, KIT_LAUNCHER));
    const plan = removeOk(port, real, '/srv/ada/scratch/.teamrig/bin/teamrig.mjs');
    assert.equal(plan.file, undefined);
    assert.deepEqual(plan.counts, { inserted: 0, unchanged: 0, changed: 0, removed: 0 });
  });

  it('takes out only its own kit home lines from a mixed teamrig group, keeping the rest and enabled: false', () => {
    const scratch = '/srv/ada/scratch/.teamrig/bin/teamrig.mjs';
    const realHandler = {
      type: 'command',
      command: `node ${KIT_LAUNCHER} --launcher-entry main --launcher-event Stop hook stop --host antigravity-cli --host-event Stop`,
      timeout: 10,
    };
    const scratchHandler = {
      type: 'command',
      command: `node ${scratch} --launcher-entry main --launcher-event Stop hook stop --host antigravity-cli --host-event Stop`,
      timeout: 10,
    };
    const mixed: JsonRecord = {
      teamrig: {
        enabled: false,
        Stop: [realHandler, scratchHandler],
      },
    };
    const plan = removeOk(port, mixed, scratch);
    assert.equal(plan.counts.removed, 1);
    assert.deepEqual(written(plan), { teamrig: { enabled: false, Stop: [realHandler] } });
  });

  it('reads its launcher path on Windows regardless of case, separator, or cmd quoting around spaces', () => {
    const windows = antigravityUserHooks('win32');
    const installed = written(mergeOk(windows, {}, SOURCE, WINDOWS_KIT_LAUNCHER));
    const plan = removeOk(windows, installed, 'd:/people/ADA B/.teamrig/bin/teamrig.mjs');
    assert.equal(plan.counts.removed, 2);
    assert.deepEqual(written(plan), {});
  });

  it('leaves legacy plugin-folder lines untouched during uninstall', () => {
    const legacy: JsonRecord = {
      teamrig: {
        Stop: [{ type: 'command', command: 'node /opt/cache/0.522.0/dist/cli/main.js hook stop --host antigravity-cli --host-event Stop', timeout: 10 }],
      },
    };
    const plan = removeOk(port, legacy, KIT_LAUNCHER);
    assert.equal(plan.file, undefined);
    assert.equal(plan.counts.removed, 0);
  });

  it('returns file: undefined when the teamrig group is absent and refuses a non-object teamrig group', () => {
    const absent = removeOk(port, { custom: { Stop: [] } }, KIT_LAUNCHER);
    assert.equal(absent.file, undefined);
    assert.ok(port.kitLauncher !== undefined);
    const bad = port.kitLauncher.remove({ teamrig: 'bad' }, launcherAt(KIT_LAUNCHER));
    assert.deepEqual(bad, { ok: false, problem: 'the Antigravity hooks file has a non-object teamrig group' });
  });

  it('handles POSIX single-quote escapes, partial matcher-group removal, lookalikes, and malformed command quoting', () => {
    const quotedPosix = "/srv/ada's kit/.teamrig/bin/teamrig.mjs";
    const installed = written(mergeOk(port, {}, SOURCE, quotedPosix));
    const removedQuoted = removeOk(port, installed, quotedPosix);
    assert.equal(removedQuoted.counts.removed, 2);
    assert.deepEqual(written(removedQuoted), {});

    const customHandler = { type: 'command', command: 'echo mine; rm', timeout: 5 };
    const ownGuard = {
      type: 'command',
      command: `node ${KIT_LAUNCHER} --launcher-entry guard-main --launcher-event PreToolUse hook push-guard --host antigravity-cli --host-event PreToolUse`,
      timeout: 15,
    };
    const mixedTool: JsonRecord = {
      teamrig: {
        PreToolUse: [
          { matcher: 'run_command', hooks: [customHandler, ownGuard] },
          { matcher: 'read_file', hooks: [customHandler] },
        ],
        Stop: [
          { type: 'command', command: 'node  /double/space' },
          { type: 'command', command: "node '/unclosed" },
          { type: 'command', command: 'node /trailing/space ' },
          { type: 'command', command: `node ${KIT_LAUNCHER} --launcher-entry other --launcher-event Stop hook stop` },
          { type: 'command', command: `node ${KIT_LAUNCHER} --launcher-entry main --launcher-event Stop not-hook stop` },
        ],
        SessionStart: [],
      },
    };
    const partial = removeOk(port, mixedTool, KIT_LAUNCHER);
    assert.equal(partial.counts.removed, 1);
    assert.deepEqual(written(partial), {
      teamrig: {
        PreToolUse: [
          { matcher: 'run_command', hooks: [customHandler] },
          { matcher: 'read_file', hooks: [customHandler] },
        ],
        Stop: mixedTool['teamrig'] && isRecord(mixedTool['teamrig']) ? mixedTool['teamrig']['Stop'] : [],
        SessionStart: [],
      },
    });

    const windows = antigravityUserHooks('win32');
    const winBadLines: JsonRecord = {
      teamrig: {
        Stop: [
          { type: 'command', command: 'node  "C:\\double\\space"' },
          { type: 'command', command: 'node "C:\\unclosed' },
          { type: 'command', command: 'node C:\\odd"quote"' },
          { type: 'command', command: 'node "C:\\adjacent"x' },
          { type: 'command', command: 'node "C:\\odd\\slash\\"' },
          { type: 'command', command: 'node "C:\\even\\slash\\\\" hook stop' },
          { type: 'command', command: 'node C:\\bad;char' },
          { type: 'command', command: 'node C:\\trailing ' },
        ],
      },
    };
    const winNone = removeOk(windows, winBadLines, WINDOWS_KIT_LAUNCHER);
    assert.equal(winNone.file, undefined);
    assert.equal(winNone.counts.removed, 0);
  });
});

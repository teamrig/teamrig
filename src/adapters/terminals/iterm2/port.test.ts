import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PaneOpen } from '../../../plugin-api/index.ts';
import { terminalDeps } from '../../../testing/adapter-deps.ts';
import { FakeProcesses } from '../../../testing/fake-processes.ts';
import { iterm2Port } from './port.ts';

const PANE: PaneOpen = { title: 'worker [p1]', folder: '/work/my repo', argv: ['claude', "it's"], window: undefined, focus: 'take', identity: {}, wakeToken: 'token' };
const ENV = { PATH: '/bin' };

/** The AppleScript lines of an osascript run, each the argument after a `-e`. */
function lines(args: readonly string[]): readonly string[] {
  return args.flatMap((arg, index) => (args[index - 1] === '-e' ? [arg] : []));
}

describe('the iTerm2 port', () => {
  it('opens a tab that runs the command as quoted shell text and is named by the title, both handed to AppleScript as run arguments', async () => {
    const processes = new FakeProcesses().onStart('osascript', { kind: 'started', end: 'exited' });
    assert.deepEqual(await iterm2Port(terminalDeps({ platform: 'darwin', processes, env: ENV })).open(PANE), { kind: 'opened', pane: 'worker [p1]' });
    const [started] = processes.started;
    assert.equal(started?.command, 'osascript');
    assert.equal(started?.cwd, '/work/my repo');
    assert.deepEqual(started?.env, ENV);
    assert.equal(started?.mode, 'exit');
    assert.deepEqual(started?.args.slice(-2), ["cd '/work/my repo' && 'claude' 'it'\\''s'", 'worker [p1]']);
    const script = lines(started?.args ?? []);
    assert.equal(script[1], 'tell application "iTerm2"');
    assert.ok(script.includes('set newTab to (create tab with default profile)'));
    assert.ok(script.includes('set name to (item 2 of argv)'));
    assert.ok(script.includes('write text (item 1 of argv)'));
    // Neither the command nor the title is ever part of the script's own text.
    assert.equal(
      script.some((line) => line.includes('claude') || line.includes('worker')),
      false,
    );
  });

  it('opens a window when iTerm2 has none, a tab of the current one otherwise', async () => {
    const processes = new FakeProcesses().onStart('osascript', { kind: 'started', end: 'exited' });
    await iterm2Port(terminalDeps({ platform: 'darwin', processes })).open(PANE);
    const script = lines(processes.started[0]?.args ?? []);
    const none = script.indexOf('if theWindow is missing value then');
    assert.ok(none > 0);
    assert.equal(script[none + 1], 'set theWindow to (create window with default profile)');
  });

  it('brings iTerm2 forward and stays on the new tab only when the focus is taken', async () => {
    const take = new FakeProcesses().onStart('osascript', { kind: 'started', end: 'exited' });
    await iterm2Port(terminalDeps({ platform: 'darwin', processes: take })).open(PANE);
    assert.equal(lines(take.started[0]?.args ?? []).includes('activate'), true);
    assert.equal(lines(take.started[0]?.args ?? []).includes('tell previousTab to select'), false);
    const keep = new FakeProcesses().onStart('osascript', { kind: 'started', end: 'exited' });
    await iterm2Port(terminalDeps({ platform: 'darwin', processes: keep })).open({ ...PANE, focus: 'keep' });
    assert.equal(lines(keep.started[0]?.args ?? []).includes('activate'), false);
    assert.equal(lines(keep.started[0]?.args ?? []).includes('tell previousTab to select'), true);
  });

  it('answers failed, with why, when osascript is missing or fails', async () => {
    assert.deepEqual(await iterm2Port(terminalDeps()).open(PANE), { kind: 'failed', why: 'osascript is not installed' });
    const failing = new FakeProcesses().onStart('osascript', { kind: 'failed', error: 'exited with code 1: Can’t get application "iTerm2".' });
    assert.deepEqual(await iterm2Port(terminalDeps({ processes: failing })).open(PANE), { kind: 'failed', why: 'exited with code 1: Can’t get application "iTerm2".' });
  });

  it('serves open alone, answering unserved to every other request', async () => {
    const port = iterm2Port(terminalDeps());
    assert.deepEqual((await port.capabilities()).requests, ['open']);
    assert.deepEqual(await port.focus('worker'), { kind: 'unserved' });
    assert.deepEqual(await port.list(), { kind: 'unserved' });
  });
});

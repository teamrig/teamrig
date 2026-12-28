import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PaneOpen } from '../../../plugin-api/index.ts';
import { terminalDeps } from '../../../testing/adapter-deps.ts';
import { FakeProcesses } from '../../../testing/fake-processes.ts';
import { windowsConsolePort } from './port.ts';

const DEFAULT_CMD = 'C:\\Windows\\System32\\cmd.exe';
const TITLE = '[shop] api';
const PANE: PaneOpen = {
  title: TITLE,
  folder: 'C:\\w\\shop & co',
  argv: ['C:\\node dir\\node.exe', 'launch', '--home', 'C:\\'],
  window: undefined,
  focus: 'take',
  identity: {},
  wakeToken: 'token',
};

function opening(): FakeProcesses {
  return new FakeProcesses().onStart(DEFAULT_CMD, { kind: 'started', end: 'exited' });
}

describe('the Windows console port', () => {
  it("opens a window of its own through cmd's start, titled, in the folder, each argument quoted as written (T3272)", async () => {
    const processes = opening();
    assert.deepEqual(await windowsConsolePort(terminalDeps({ processes })).open(PANE), { kind: 'opened', pane: TITLE });
    assert.deepEqual(processes.started, [
      {
        command: DEFAULT_CMD,
        args: ['/d', '/v:off', '/s', '/c', '"start "[shop] api" /d "C:\\w\\shop & co" "C:\\node dir\\node.exe" "launch" "--home" "C:\\\\""'],
        cwd: PANE.folder,
        mode: 'exit',
        verbatim: true,
      },
    ]);
  });

  it('starts the cmd ComSpec names by a full path, and the one in System32 for a bare name, never a file of the pane folder', async () => {
    for (const [ComSpec, command] of [['D:\\Win\\System32\\cmd.exe', 'D:\\Win\\System32\\cmd.exe'], ['cmd.exe', DEFAULT_CMD]] as const) {
      const processes = new FakeProcesses().onStart(command, { kind: 'started', end: 'exited' });
      assert.equal((await windowsConsolePort(terminalDeps({ env: { ComSpec }, processes })).open(PANE)).kind, 'opened');
      assert.deepEqual(processes.started.map((request) => request.command), [command]);
    }
  });

  it('will not hand cmd a text it would expand or end early, and starts nothing', async () => {
    for (const unsafe of ['%TEMP%', 'say "hi"', 'line\nbreak']) {
      for (const pane of [{ ...PANE, title: unsafe }, { ...PANE, folder: unsafe }, { ...PANE, argv: ['claude', unsafe] }]) {
        const processes = opening();
        assert.deepEqual(await windowsConsolePort(terminalDeps({ processes })).open(pane), {
          kind: 'failed',
          why: `cmd would misread ${JSON.stringify(unsafe)} (it holds " % or a control character)`,
        });
        assert.deepEqual(processes.started, []);
      }
    }
  });

  it("opens a path Windows Terminal would split, as cmd reads ; ! ^ & and | as plain text inside quotes", async () => {
    const answer = await windowsConsolePort(terminalDeps({ processes: opening() })).open({ ...PANE, folder: 'C:\\a;b!^&|c' });
    assert.equal(answer.kind, 'opened');
  });

  it('answers failed, with why, when cmd.exe is missing or its start fails', async () => {
    assert.deepEqual(await windowsConsolePort(terminalDeps()).open(PANE), { kind: 'failed', why: 'cmd.exe is not installed' });
    const failing = new FakeProcesses().onStart(DEFAULT_CMD, { kind: 'failed', error: 'exited with code 1' });
    assert.deepEqual(await windowsConsolePort(terminalDeps({ processes: failing })).open(PANE), { kind: 'failed', why: 'exited with code 1' });
  });

  it('serves open alone, answering unserved to every other request', async () => {
    const port = windowsConsolePort(terminalDeps());
    assert.deepEqual((await port.capabilities()).requests, ['open']);
    assert.deepEqual(await port.focus(TITLE), { kind: 'unserved' });
  });
});

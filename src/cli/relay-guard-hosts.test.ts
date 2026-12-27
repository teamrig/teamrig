import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { DOCS_BUILT_HOOK_INPUTS } from '../adapters/hosts/antigravity-cli/testing/hook-inputs.ts';
import { SOURCE_BUILT_HOOK_INPUTS } from '../adapters/hosts/codex-cli/testing/hook-inputs.ts';
import { loadShippedHosts } from '../composition/host-ports.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { APP, bash, CliHarness, KIT, TEAM, USER_HOME, type CliResult } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

/** How one AI CLI hands its guards a shell line and a new file, as its own payload. */
interface HostCalls {
  /** The words after the hook's name that pick the host's shape. */
  readonly words: readonly string[];
  readonly shell: (command: string) => string;
  readonly write: (path: string) => string;
}

const codexCall = SOURCE_BUILT_HOOK_INPUTS.preToolUseShell.input;
const agyCall = DOCS_BUILT_HOOK_INPUTS.preToolUseShell.input;

function openCodeCall(tool: string, input: Readonly<Record<string, string>>): string {
  return JSON.stringify({ tool, sessionID: 's1', id: 'c1', input, __teamrig_host: 'tool.execute.before', __teamrig_cwd: APP });
}

function agyToolCall(name: string, args: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ ...agyCall, cwd: APP, workspacePaths: [APP], toolCall: { name, args } });
}

const HOSTS: Readonly<Record<string, HostCalls>> = {
  'claude-code': {
    words: [],
    shell: bash,
    write: (path) => JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path, content: '{}' }, cwd: APP }),
  },
  'codex-cli': {
    words: ['--host', 'codex-cli'],
    shell: (command) => JSON.stringify({ ...codexCall, cwd: APP, tool_input: { command } }),
    write: (path) => {
      const patch = ['*** Begin Patch', `*** Add File: ${path}`, '+{}', '*** End Patch'].join('\n');
      return JSON.stringify({ ...codexCall, cwd: APP, tool_name: 'apply_patch', tool_input: { command: patch } });
    },
  },
  'antigravity-cli': {
    words: ['--host', 'antigravity-cli', '--host-event', 'PreToolUse'],
    shell: (command) => agyToolCall('run_command', { CommandLine: command, Cwd: APP }),
    write: (path) => agyToolCall('write_to_file', { TargetFile: path, Overwrite: true, CodeContent: '{}' }),
  },
  opencode: {
    words: ['--host', 'opencode', '--host-event', 'tool.execute.before'],
    shell: (command) => openCodeCall('bash', { command }),
    write: (path) => openCodeCall('write', { filePath: path, content: '{}' }),
  },
};

const shippedHosts = await loadShippedHosts(hostDeps().run);
const PEERS = join(KIT, 'relay', 'peers.json');

/** What a guard answers a call of the host's, on a team that lists the host. */
function answer(id: string, guard: string, call: (host: HostCalls) => string): Promise<CliResult> {
  const host = HOSTS[id];
  assert.ok(host !== undefined, `no payload shapes for ${id}`);
  const kit = new CliHarness({ ...TEAM, hosts: [...new Set(['claude-code', id])] });
  const options = { stdin: call(host), shippedHosts, userHome: resolve(USER_HOME), platform: process.platform, env: { TEAMRIG_SESSION: 'alpha' } };
  return kit.run(['hook', guard, ...host.words], options);
}

/** All a guard's answer says, whichever stream the host reads it from. */
function textOf(result: CliResult): string {
  return [...result.stdout, ...result.stderr].join('\n');
}

describe('the relay client is kept from sessions on every AI CLI (T7812)', () => {
  it('has the payloads of every host teamrig ships with', () => {
    assert.deepEqual(Object.keys(HOSTS).sort(), Object.keys(shippedHosts).sort());
  });

  for (const id of Object.keys(shippedHosts)) {
    it(`${id}: refuses a command that changes whom the relay client trusts, and runs its status`, async () => {
      const refused = await answer(id, 'exec-guard', (host) => host.shell('teamrig relay pair'));
      assert.match(textOf(refused), /"deny"/);
      assert.match(textOf(refused), /which machines this one trusts/);
      const status = await answer(id, 'exec-guard', (host) => host.shell('teamrig relay status'));
      assert.equal(status.code, EXIT.ok);
      assert.doesNotMatch(textOf(status), /"deny"/);
    });

    it(`${id}: refuses a shell line and a file tool that write the relay client's folder, and not the folder beside it`, async () => {
      for (const call of [(host: HostCalls) => host.shell(`echo {} > ${PEERS.replaceAll('\\', '/')}`), (host: HostCalls) => host.write(PEERS)]) {
        const refused = await answer(id, 'install-guard', call);
        assert.match(textOf(refused), /"deny"/);
        assert.match(textOf(refused), /decides which machines this one trusts/);
      }
      const beside = await answer(id, 'install-guard', (host) => host.write(join(KIT, 'teams', 'app', 'notes.md')));
      assert.equal(beside.code, EXIT.ok);
      assert.doesNotMatch(textOf(beside), /"deny"/);
    });
  }
});

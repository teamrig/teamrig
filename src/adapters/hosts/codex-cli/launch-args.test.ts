import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionStart } from '../../../plugin-api/index.ts';
import { CodexLaunchRefusedError, launchArgs, PROGRAM, RESTRICTIONS } from './launch-args.ts';

const NEW: SessionStart = {
  name: undefined,
  model: undefined,
  effort: undefined,
  resume: undefined,
  settingsFile: undefined,
  pluginDirs: [],
  prompt: undefined,
  sandbox: undefined,
  approval: undefined,
  network: undefined,
  pinsInConfig: false,
  writeFolders: [],
};
/** The override every start carries, so no guard is passed by a line sent into an interactive shell (T5270 C2). */
const NO_TTY = ['-c', 'features.unified_exec_tty=false'];

/** The workspace-write keys a project's config could widen, pinned with the network off or on (T6079 E4). */
function pinned(network: boolean): readonly string[] {
  return [
    '-c',
    'sandbox_workspace_write.writable_roots=[]',
    '-c',
    `sandbox_workspace_write.network_access=${network}`,
    '-c',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    '-c',
    'sandbox_workspace_write.exclude_slash_tmp=true',
  ];
}

describe("Codex CLI's launch arguments", () => {
  it("names npm's `codex` program", () => {
    assert.equal(PROGRAM, 'codex');
  });

  it('passes only the tty override for a new session left to Codex', () => {
    assert.deepEqual(launchArgs(NEW), NO_TTY);
  });

  it('turns interactive shells off on every start, a resume too, before the session flags (T5270 C2)', () => {
    for (const start of [NEW, { ...NEW, resume: 'thread-1' }, { ...NEW, model: 'm', effort: 'low', prompt: 'p' }]) {
      const args = launchArgs(start);
      const at = args.indexOf('features.unified_exec_tty=false');
      assert.ok(at > 0, JSON.stringify(args));
      assert.equal(args[at - 1], '-c');
      const promptAt = args.indexOf('--');
      assert.ok(promptAt === -1 || at < promptAt, JSON.stringify(args));
    }
  });

  it('resumes the session it names with the `resume` subcommand first', () => {
    assert.deepEqual(launchArgs({ ...NEW, resume: 'thread-1', model: 'gpt-5' }), ['resume', 'thread-1', ...NO_TTY, '--model', 'gpt-5']);
  });

  it('sets the model with --model and the effort through the model_reasoning_effort config key', () => {
    assert.deepEqual(launchArgs({ ...NEW, model: 'gpt-5', effort: 'high' }), [...NO_TTY, '--model', 'gpt-5', '-c', 'model_reasoning_effort=high']);
  });

  it('puts the first prompt last, as one argument after `--`, behind every flag', () => {
    const args = launchArgs({ ...NEW, resume: 't', model: 'm', effort: 'low', prompt: 'start --model x' });
    assert.deepEqual(args, ['resume', 't', ...NO_TTY, '--model', 'm', '-c', 'model_reasoning_effort=low', '--', 'start --model x']);
  });

  it('keeps a prompt starting with "-" behind `--`, so Codex never reads it as a flag', () => {
    assert.deepEqual(launchArgs({ ...NEW, prompt: '--some-flag' }), [...NO_TTY, '--', '--some-flag']);
  });

  it('refuses a resume id starting with "-" rather than pass it where Codex reads a flag', () => {
    assert.throws(() => launchArgs({ ...NEW, resume: '--full-auto' }), CodexLaunchRefusedError);
  });

  it('passes nothing for a shown name or a settings file, since Codex has no flag for either', () => {
    assert.deepEqual(launchArgs({ ...NEW, name: 'tr-dev', settingsFile: 'team-settings.json' }), NO_TTY);
  });

  it("passes the sandbox with --sandbox in Codex's word, none as danger-full-access (T6012)", () => {
    assert.deepEqual(launchArgs({ ...NEW, sandbox: 'read-only' }), [...NO_TTY, '--sandbox', 'read-only']);
    assert.deepEqual(launchArgs({ ...NEW, sandbox: 'workspace-write' }), [...NO_TTY, '--sandbox', 'workspace-write', ...pinned(false)]);
    assert.deepEqual(launchArgs({ ...NEW, sandbox: 'none' }), [...NO_TTY, '--sandbox', 'danger-full-access']);
  });

  it("pins workspace-write's write roots, temp folders and network over a project's config, the network off unless the start turns it on (T6079 E4)", () => {
    assert.deepEqual(launchArgs({ ...NEW, sandbox: 'workspace-write', network: false }), [...NO_TTY, '--sandbox', 'workspace-write', ...pinned(false)]);
    assert.deepEqual(launchArgs({ ...NEW, sandbox: 'workspace-write', network: true }), [...NO_TTY, '--sandbox', 'workspace-write', ...pinned(true)]);
    // The keys are workspace-write's own: no other sandbox, and no start that leaves the sandbox to Codex, reads them.
    for (const sandbox of ['read-only', 'none', undefined] as const) {
      const args = launchArgs({ ...NEW, sandbox, network: true });
      assert.ok(!args.some((arg) => arg.startsWith('sandbox_workspace_write.')), JSON.stringify(args));
    }
  });

  it("passes none of workspace-write's pins when the person's own config holds them, and still the sandbox (T6512)", () => {
    assert.deepEqual(launchArgs({ ...NEW, sandbox: 'workspace-write', network: true, pinsInConfig: true }), [...NO_TTY, '--sandbox', 'workspace-write']);
  });

  it('passes the approval with --ask-for-approval, on a resume too, before the prompt (T6012)', () => {
    assert.deepEqual(launchArgs({ ...NEW, resume: 't', sandbox: 'workspace-write', approval: 'on-request', prompt: 'go' }), [
      'resume',
      't',
      ...NO_TTY,
      '--sandbox',
      'workspace-write',
      ...pinned(false),
      '--ask-for-approval',
      'on-request',
      '--',
      'go',
    ]);
  });

  describe("the start's write folders (T5989)", () => {
    // Two folders, to show each is added: the launcher passes whatever the core names, which is the task folder today.
    const TASKS = '/kit/teams/app/tasks';
    const OTHER = '/kit/shared';
    const FOLDERS = [TASKS, OTHER];
    const ADDED = ['--add-dir', TASKS, '--add-dir', OTHER];

    it('adds each as a write root under workspace-write, after the pins that drop every other root', () => {
      assert.deepEqual(launchArgs({ ...NEW, sandbox: 'workspace-write', writeFolders: FOLDERS }), [...NO_TTY, '--sandbox', 'workspace-write', ...pinned(false), ...ADDED]);
    });

    // Codex exits 1 on an --add-dir its effective sandbox cannot take, and an untrusted project's default is read-only
    // (T7648): a start that leaves the sandbox to the person's config adds none, a resume neither.
    it("adds none when the sandbox is left to the person's config, a resume neither", () => {
      assert.deepEqual(launchArgs({ ...NEW, writeFolders: FOLDERS }), [...NO_TTY]);
      assert.deepEqual(launchArgs({ ...NEW, resume: 't', writeFolders: FOLDERS, prompt: 'go' }), ['resume', 't', ...NO_TTY, '--', 'go']);
    });

    it('adds none under read-only, which writes nowhere, or full access, which writes there already', () => {
      for (const sandbox of ['read-only', 'none'] as const) {
        const args = launchArgs({ ...NEW, sandbox, writeFolders: FOLDERS });
        assert.ok(!args.includes('--add-dir'), JSON.stringify(args));
      }
    });

    it('adds none for a start that needs none', () => {
      assert.deepEqual(launchArgs({ ...NEW, sandbox: 'workspace-write' }), [...NO_TTY, '--sandbox', 'workspace-write', ...pinned(false)]);
    });

    it('refuses a folder starting with "-" rather than pass it where Codex reads a flag', () => {
      assert.throws(() => launchArgs({ ...NEW, sandbox: 'workspace-write', writeFolders: ['--dangerously-bypass-approvals-and-sandbox'] }), CodexLaunchRefusedError);
    });
  });

  it('declares every sandbox and the approval words its flag takes, granular not among them', () => {
    assert.deepEqual(RESTRICTIONS.sandboxes, ['read-only', 'workspace-write', 'none']);
    assert.deepEqual(RESTRICTIONS.approvals, ['untrusted', 'on-request', 'on-failure', 'never']);
    assert.equal(RESTRICTIONS.network, true);
  });

  it('ranks its approval words strictest first, on-request and on-failure one tier as neither asks at every step the other does (T7504)', () => {
    assert.deepEqual(RESTRICTIONS.approvalOrder, [['untrusted'], ['on-request', 'on-failure'], ['never']]);
  });
});

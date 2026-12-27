import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  agentWriteRefusal,
  isPersonWriter,
  isSettingsWriter,
  PERSON_WRITERS,
  personWriteRefusal,
  SETTINGS_WRITER_WORDS,
  SETTINGS_WRITERS,
  settingsWriteRefusal,
  WRITE_SWITCH,
} from '../core/settings-writers.ts';
import { CliHarness } from '../testing/cli-harness.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeTerminal } from '../testing/fake-terminal.ts';
import { hostNaming, NO_MARK_HOST, NO_SESSION_HOST } from '../testing/host.ts';
import { COMMAND_EFFECTS, COMMAND_SWITCHES } from './run.ts';
import { EXIT } from './runtime.ts';

const UNDER_CLAUDE_CODE = { env: { CLAUDECODE: '1' } };
/** A host that is not shipped, naming a mark of its own. */
const OTHER_HOST = hostNaming({ marks: ['OTHER_AGENT'], identity: [] });

/** Every settings writer, as its words: `permissions trim`, or its one word: `install`. */
const WRITERS = [...[...SETTINGS_WRITERS].flatMap(([group, actions]) => [...actions].map((action) => `${group} ${action}`)), ...SETTINGS_WRITER_WORDS];

describe('settings writers where an agent runs them (T3083)', () => {
  it('names only write commands of the CLI that take --yes, and knows none else', () => {
    assert.equal(WRITERS.length, 23);
    // install runs kit install's and setup hosts' writes in one (T7017).
    assert.ok(isSettingsWriter('install'));
    // setup hosts installs the plugin or writes a host's hooks, as setup hooks does (T6961); setup skills writes neither.
    assert.ok(isSettingsWriter('setup hosts'));
    assert.equal(isSettingsWriter('setup skills'), false);
    assert.ok(WRITERS.includes('channel stable') && WRITERS.includes('channel preview'));
    for (const command of WRITERS) {
      assert.equal(COMMAND_EFFECTS[command], 'write', command);
      assert.ok(COMMAND_SWITCHES[command]?.includes(WRITE_SWITCH), command);
      assert.ok(isSettingsWriter(command), command);
    }
    for (const command of ['permissions', 'automode status', 'config get', 'setup', 'permissions trim --yes', 'statusline install extra', 'install extra', 'kit']) {
      assert.equal(isSettingsWriter(command), false, command);
    }
  });

  it('refuses each one with --yes under CLAUDECODE before it loads, naming the routes the owner runs it by', async () => {
    const kit = new CliHarness();
    for (const command of WRITERS) {
      const result = await kit.run([...command.split(' '), `--${WRITE_SWITCH}`], UNDER_CLAUDE_CODE);
      assert.equal(result.code, EXIT.refused, command);
      assert.deepEqual(result.stdout, [`REFUSED ${settingsWriteRefusal(command, 'CLAUDECODE')}`], command);
    }
    assert.match(
      settingsWriteRefusal('permissions trim', 'CLAUDECODE'),
      /^`teamrig permissions trim --yes` changes Claude Code's settings, a host's hooks, .* refused where an agent runs it \(CLAUDECODE is set: an agent's tool call, a script it runs or a hook\); run it without --yes for its preview, and the owner types `\/teamrig permissions trim --yes` in a tab or runs it in their own terminal\.$/,
    );
    assert.match(settingsWriteRefusal('permissions trim', undefined), / refused where an agent runs it \(an agent's tool call, a script it runs or a hook\); /);
    assert.match(
      settingsWriteRefusal('team export', 'CLAUDECODE'),
      /^`teamrig team export --yes` copies whole teams' registers, notes and memory out to a bundle folder or in from one, a move of team data only the owner makes, so it is refused where an agent runs it \(CLAUDECODE is set: /,
    );
    assert.match(settingsWriteRefusal('team import', undefined), /^`teamrig team import --yes` copies whole teams' registers/);
    assert.match(settingsWriteRefusal('team', undefined), /^`teamrig team --yes` copies whole teams' registers/);
    assert.match(
      settingsWriteRefusal('team detach', 'CLAUDECODE'),
      /^`teamrig team detach --yes` writes a team's config, roles and rules as a root team of its own, a change of who approves its work only the owner makes, so it is refused where an agent runs it \(CLAUDECODE is set: /,
    );
  });

  it("refuses each one with --yes under a shipped host's mark whatever host runs, the mark named", async () => {
    const kit = new CliHarness();
    for (const host of [OTHER_HOST, NO_SESSION_HOST, NO_MARK_HOST]) {
      for (const command of WRITERS) {
        const result = await kit.run([...command.split(' '), `--${WRITE_SWITCH}`], { ...UNDER_CLAUDE_CODE, host });
        assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED ${settingsWriteRefusal(command, 'CLAUDECODE')}`]], command);
      }
    }
    const own = await kit.run(['permissions', 'trim', `--${WRITE_SWITCH}`], { env: { OTHER_AGENT: '1' }, host: OTHER_HOST });
    assert.deepEqual([own.code, own.stdout], [EXIT.refused, [`REFUSED ${settingsWriteRefusal('permissions trim', 'OTHER_AGENT')}`]]);
  });

  it("refuses each one with --yes on a host that tells no agent's run from the person's, with the host's reason, and still previews there", async () => {
    const kit = new CliHarness();
    for (const [host, notice] of [
      [NO_SESSION_HOST, 'no session of the host is told'],
      [NO_MARK_HOST, "its session launcher names no mark of an agent's run"],
    ] as const) {
      for (const command of WRITERS) {
        const result = await kit.run([...command.split(' '), `--${WRITE_SWITCH}`], { host });
        assert.equal(result.code, EXIT.refused, command);
        assert.deepEqual(
          result.stdout,
          [
            `REFUSED \`teamrig ${command} --yes\` is for the person alone, so it is refused on a host where an agent's run cannot be told from theirs (${notice}); the host's adapter must name a mark of an agent's run in its declaration's sessionVariables.marks and fill its session launcher port`,
          ],
          command,
        );
      }
      const preview = await kit.run(['permissions', 'trim'], { host });
      assert.equal(preview.stdout.some((line) => line.includes('is for the person alone')), false);
    }
  });

  it('leaves the preview, an empty CLAUDECODE and a run outside Claude Code to the command itself', async () => {
    const kit = new CliHarness();
    const refusedHere = (stdout: readonly string[]): boolean => stdout.some((line) => line.includes('is refused where an agent runs it'));
    for (const [argv, env] of [
      [['permissions', 'trim'], { CLAUDECODE: '1' }],
      [['statusline', 'install', '--yes'], { CLAUDECODE: '' }],
      [['config', 'migrate', '--yes'], {}],
    ] as const) {
      const result = await kit.run([...argv], { env });
      assert.equal(refusedHere(result.stdout), false, argv.join(' '));
    }
  });
});

/** Every person writer, as its words: `key add`. */
const PERSON_RUNS = [...PERSON_WRITERS].flatMap(([group, { actions }]) => [...actions].map((action) => `${group} ${action}`));
/** Those the CLI has a command for. */
const PERSON_COMMANDS = PERSON_RUNS.filter((command) => COMMAND_EFFECTS[command] !== undefined);

describe('person writers where an agent runs them (T5234)', () => {
  it('names the writes of the key and relay groups, and no read of either', () => {
    assert.deepEqual(PERSON_RUNS, ['key add', 'key remove', 'relay pair', 'relay join', 'relay accept', 'relay revoke', 'relay use', 'relay issuer']);
    assert.deepEqual(PERSON_COMMANDS, ['key add', 'key remove']);
    for (const command of PERSON_RUNS) {
      assert.ok(isPersonWriter(command), command);
      assert.equal(isSettingsWriter(command), false, command);
    }
    for (const command of ['key', 'key list', 'key check', 'key add acme', 'relay', 'relay status', 'permissions trim']) {
      assert.equal(isPersonWriter(command), false, command);
    }
  });

  it('refuses each one under CLAUDECODE with no --yes before it loads, naming the person\'s own terminal', async () => {
    const kit = new CliHarness();
    for (const command of PERSON_COMMANDS) {
      const result = await kit.run([...command.split(' '), 'acme'], UNDER_CLAUDE_CODE);
      assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED ${personWriteRefusal(command, 'CLAUDECODE')}`]], command);
    }
    assert.equal(
      personWriteRefusal('key add', 'CLAUDECODE'),
      "`teamrig key add` saves or removes a key in the host's credential store, a person's own act, so it is refused where an agent runs it (CLAUDECODE is set: an agent's tool call, a script it runs or a hook); the person runs it in their own terminal.",
    );
    assert.match(personWriteRefusal('key', undefined), /^`teamrig key` saves or removes a key .* refused where an agent runs it \(an agent's tool call, /);
  });

  it("refuses each one on a host that tells no agent's run from the person's", async () => {
    const kit = new CliHarness();
    for (const command of PERSON_COMMANDS) {
      const result = await kit.run([...command.split(' '), 'acme'], { host: NO_MARK_HOST });
      assert.deepEqual(
        [result.code, result.stdout],
        [
          EXIT.refused,
          [
            `REFUSED \`teamrig ${command}\` is for the person alone, so it is refused on a host where an agent's run cannot be told from theirs (its session launcher names no mark of an agent's run); the host's adapter must name a mark of an agent's run in its declaration's sessionVariables.marks and fill its session launcher port`,
          ],
        ],
        command,
      );
    }
  });

  it("leaves a run with no mark to the command's own terminal check, and key list under a mark too", async () => {
    const kit = new CliHarness();
    const refusedHere = (stdout: readonly string[]): boolean => stdout.some((line) => line.includes('is refused where an agent runs it'));
    for (const [argv, env] of [
      [['key', 'add', 'acme'], {}],
      [['key', 'remove', 'acme'], { CLAUDECODE: '' }],
      [['key', 'list'], { CLAUDECODE: '1' }],
    ] as const) {
      const store = new FakeCredentials();
      const result = await kit.run([...argv], { env, credentials: store, keys: { keeper: store, terminal: new FakeTerminal(false) } });
      assert.equal(refusedHere(result.stdout), false, argv.join(' '));
    }
  });

  it("says what a relay command changes, before the CLI has one (T7812)", () => {
    assert.equal(
      agentWriteRefusal('relay pair', 'CLAUDECODE'),
      "`teamrig relay pair` changes which machines this one trusts or which relay carries its mail, a person's own act, so it is refused where an agent runs it (CLAUDECODE is set: an agent's tool call, a script it runs or a hook); the person runs it in their own terminal.",
    );
  });

  it('dispatches a refusal by group', () => {
    assert.equal(agentWriteRefusal('key remove', 'CLAUDECODE'), personWriteRefusal('key remove', 'CLAUDECODE'));
    assert.equal(agentWriteRefusal('channel preview', 'CLAUDECODE'), settingsWriteRefusal('channel preview', 'CLAUDECODE'));
  });
});

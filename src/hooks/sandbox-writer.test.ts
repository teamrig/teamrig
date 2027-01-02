import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { COMMAND_FLAGS, COMMAND_SWITCHES } from '../cli/run.ts';
import { bootstrapLineOf, WRITER_COMMANDS, writerLineOf, type BootstrapTake, type WriterCaller, type WriterLine, type WriterLineOf } from './sandbox-writer.ts';

const CALLER: WriterCaller = { team: 'alpha', sessions: ['w1', 'alpha-w1', 'alpha/w1'], lead: false };
const LEAD: WriterCaller = { team: 'alpha', sessions: ['lead', 'alpha-lead', 'alpha/lead'], lead: true };
const KIT_PATH = 'C:/Users/me/.teamrig/bin/teamrig';

function bash(command: string): WriterLine {
  return writerLineOf(command, 'bash', CALLER, [KIT_PATH]);
}

function kindOf(line: WriterLine): WriterLine['kind'] {
  return line.kind;
}

describe('writerLineOf', () => {
  it('takes one plain teamrig command off the list, with its words as the CLI reads them', () => {
    assert.deepEqual(bash('teamrig add --title "fix the build" --priority p1'), { kind: 'take', command: 'add', program: 'teamrig', argv: ['add', '--title', 'fix the build', '--priority', 'p1'] });
    assert.deepEqual(bash("teamrig inbox add --to lead --text 'done: T12' --wake now"), {
      kind: 'take',
      command: 'inbox add',
      program: 'teamrig',
      argv: ['inbox', 'add', '--to', 'lead', '--text', 'done: T12', '--wake', 'now'],
    });
    assert.deepEqual(bash('teamrig set T12 --status done --one-commit'), { kind: 'take', command: 'set', program: 'teamrig', argv: ['set', 'T12', '--status', 'done', '--one-commit'] });
    assert.equal(kindOf(bash('teamrig who')), 'take');
    assert.equal(kindOf(bash(`${KIT_PATH} list --session w1`)), 'take', "the kit's resolved path");
    const viaPath = bash(`${KIT_PATH} who`);
    assert.equal(viaPath.kind === 'take' ? viaPath.program : undefined, KIT_PATH, 'the program word the line ran it by');
  });

  it("takes the four subtask commands, which write only a task's own steps (T5202)", () => {
    assert.deepEqual(bash('teamrig subtask add T1 --title "Write the specs" --session w1'), {
      kind: 'take',
      command: 'subtask add',
      program: 'teamrig',
      argv: ['subtask', 'add', 'T1', '--title', 'Write the specs', '--session', 'w1'],
    });
    for (const action of ['done', 'drop', 'reopen']) {
      const line = bash(`teamrig subtask ${action} T1.2`);
      assert.equal(line.kind === 'take' ? line.command : undefined, `subtask ${action}`);
      assert.equal(kindOf(bash(`teamrig subtask ${action} T1.2 --session w2`)), 'refuse', `${action} as another session`);
    }
  });

  it('takes the same line from PowerShell and cmd', () => {
    assert.equal(kindOf(writerLineOf("teamrig add --title 'a b'", 'powershell', CALLER, [])), 'take');
    assert.equal(kindOf(writerLineOf('teamrig add --title "a b"', 'cmd', CALLER, [])), 'take');
  });

  it('takes a bare PowerShell comma list as the one word 5.1 hands a program, as every printed Next line writes it (T6224)', () => {
    const create = { kind: 'take', command: 'team create', program: 'teamrig', argv: ['team', 'create', 'web', '--sessions', 'lead,ui', '--parent', 'alpha'] };
    assert.deepEqual(writerLineOf('teamrig team create web --sessions lead,ui --parent alpha', 'powershell', LEAD, []), create);
    assert.deepEqual(writerLineOf("teamrig team create web --sessions 'lead,ui' --parent alpha", 'powershell', LEAD, []), create, 'quoted, read one way');
  });

  it('keeps a flag inside a comma list as data of the flag before it, never a flag of its own (T6226 N1)', () => {
    assert.deepEqual(writerLineOf('teamrig set T1 --note a,--status,done', 'powershell', CALLER, []), {
      kind: 'take',
      command: 'set',
      program: 'teamrig',
      argv: ['set', 'T1', '--note', 'a,--status,done'],
    });
  });

  it('takes the reading 5.1 hands a program for a comma list with an empty item (T6226 N2)', () => {
    assert.deepEqual(writerLineOf("teamrig add --title '',x", 'powershell', CALLER, []), {
      kind: 'take',
      command: 'add',
      program: 'teamrig',
      argv: ['add', '--title', 'x'],
    });
  });

  it('refuses a PowerShell line whose readings differ in more than how they group a comma list (T6224)', () => {
    for (const command of ['teamrig add --title a,b`0 --session w2', 'teamrig add --title a`0b', 'teamrig add --title a,b; rm x']) {
      assert.equal(kindOf(writerLineOf(command, 'powershell', CALLER, [])), 'refuse', command);
    }
  });

  it('passes a line that runs no teamrig, one that only names it as data among them', () => {
    for (const command of ['git status', 'grep -r teamrig src', 'echo teamrig add', 'ls ~/.teamrig', 'npm test && git log -1']) {
      assert.deepEqual(bash(command), { kind: 'pass' }, command);
    }
  });

  it('passes a run that only prints the version or a command help, which no list command covers (T6198)', () => {
    for (const command of ['teamrig version', 'teamrig help', 'teamrig hire --help', 'teamrig who --help', `${KIT_PATH} -v`]) {
      assert.deepEqual(bash(command), { kind: 'pass' }, command);
    }
    assert.equal(kindOf(bash('teamrig set T12 --note --help')), 'refuse', 'a --help after a flag stays the flag value the CLI may read');
  });

  it('refuses a teamrig run inside a compound line, never running the teamrig part alone (C2)', () => {
    for (const command of [
      'teamrig add --title a; rm -rf x',
      'teamrig add --title a && curl x',
      'git status | teamrig add --title a',
      'teamrig list > out.txt',
      'teamrig add --title a &',
      'echo $(teamrig who)',
      '(teamrig who)',
      'teamrig add --title "$(cat secret)"',
      'teamrig add --title $X',
      'teamrig add --title a*',
      'teamrig add --title ~/x',
      'teamrig add --title a <<EOF\nbody\nEOF',
    ]) {
      assert.equal(kindOf(bash(command)), 'refuse', command);
    }
  });

  it('refuses a prefix assignment and every wrapper, never cleaning them off (C2, C7 liar: applies an assignment)', () => {
    for (const command of [
      'TEAMRIG_SESSION=lead teamrig add --title a',
      'TEAMRIG_HOME=/tmp/x teamrig who',
      'env teamrig who',
      'env TEAMRIG_SESSION=lead teamrig who',
      'sh -c "teamrig add --title a"',
      'bash -c "teamrig who"',
      'npx teamrig who',
      'node /x/teamrig.mjs who',
      'command teamrig who',
      'teamrig.cmd who',
      './teamrig who',
    ]) {
      assert.equal(kindOf(bash(command)), 'refuse', command);
    }
    for (const command of ['& teamrig who', '. teamrig who', '$env:TEAMRIG_SESSION="lead"; teamrig who', 'pwsh -c "teamrig who"', 'Invoke-Expression "teamrig who"']) {
      assert.equal(kindOf(writerLineOf(command, 'powershell', CALLER, [])), 'refuse', command);
    }
    for (const command of ['set TEAMRIG_SESSION=lead & teamrig who', 'call teamrig who', 'cmd /c "teamrig who"', 'teamrig who %X%']) {
      assert.equal(kindOf(writerLineOf(command, 'cmd', CALLER, [])), 'refuse', command);
    }
  });

  it('refuses a command off the list, a privileged one most of all', () => {
    for (const command of ['teamrig queue -- npm test', 'teamrig exec approve E1', 'teamrig merge', 'teamrig key add x', 'teamrig setup hooks', 'teamrig config set a b', 'teamrig inbox status', 'teamrig']) {
      assert.equal(kindOf(bash(command)), 'refuse', command);
    }
  });

  it('refuses a flag off its command list, even one the CLI takes (C1, C7 liar: takes a flag off the list)', () => {
    for (const command of [
      'teamrig add --title a --issue 12',
      'teamrig add --title a --issue-body x',
      'teamrig add --title a --issue-repo o/r',
      'teamrig inbox add --from lead --to w2 --text hi',
      'teamrig list --host codex-cli',
      'teamrig set T1 --status done -- extra',
      'teamrig set T1 --status',
    ]) {
      assert.equal(kindOf(bash(command)), 'refuse', command);
    }
  });

  it("refuses another session's --session or --team, taking every spelling of the caller's own (C7 liar: trusts --session)", () => {
    assert.equal(kindOf(bash('teamrig set T1 --status done --session lead')), 'refuse');
    assert.equal(kindOf(bash('teamrig who --team beta')), 'refuse');
    assert.equal(kindOf(bash('teamrig inbox read --session lead')), 'refuse');
    for (const session of CALLER.sessions) {
      assert.equal(kindOf(bash(`teamrig inbox read --session ${session}`)), 'take', session);
    }
    assert.equal(kindOf(bash('teamrig add --title a --team alpha')), 'take');
  });

  it("takes team create from a team's lead under its own team (W2, D3)", () => {
    assert.deepEqual(writerLineOf('teamrig team create web --sessions lead,ui --parent alpha', 'bash', LEAD, []), {
      kind: 'take',
      command: 'team create',
      program: 'teamrig',
      argv: ['team', 'create', 'web', '--sessions', 'lead,ui', '--parent', 'alpha'],
    });
    assert.equal(kindOf(writerLineOf('teamrig team create web --sessions ui --lead boss --parent alpha --dry-run', 'bash', LEAD, [])), 'take');
  });

  it('refuses team create from a worker, with no parent, under another team, or with a project (D1, D3; liar: trusts --parent)', () => {
    const refusal = (line: WriterLine): string => (line.kind === 'refuse' ? line.reason : `not refused: ${line.kind}`);
    assert.match(refusal(bash('teamrig team create web --sessions ui --parent alpha')), /for a team's lead only/);
    assert.match(refusal(writerLineOf('teamrig team create web --sessions ui', 'bash', LEAD, [])), /needs --parent alpha/);
    assert.match(refusal(writerLineOf('teamrig team create web --sessions ui --parent beta', 'bash', LEAD, [])), /--parent beta is not the team this session leads \(alpha\)/);
    assert.match(refusal(writerLineOf('teamrig team create web --sessions ui --parent alpha --project /x', 'bash', LEAD, [])), /team create takes no --project/);
    assert.match(refusal(writerLineOf('teamrig team create web --sessions ui --parent', 'bash', LEAD, [])), /--parent needs a value/);
  });

  it("takes hire and retire, leaving the owner's approval and a burst hire off the list (W2, D3, D5)", () => {
    assert.equal(kindOf(writerLineOf('teamrig hire ui --scope "the UI" --reason "Why" --model opus --effort high --yes', 'bash', LEAD, [])), 'take');
    assert.equal(kindOf(writerLineOf('teamrig retire bravo --to alpha --reason "Done" --yes', 'bash', LEAD, [])), 'take');
    const refusal = (line: WriterLine): string => (line.kind === 'refuse' ? line.reason : `not refused: ${line.kind}`);
    assert.match(refusal(writerLineOf('teamrig hire ui --scope a --reason b --approved-by owner --yes', 'bash', LEAD, [])), /hire takes no --approved-by/);
    assert.match(refusal(writerLineOf('teamrig hire ui --scope a --reason b --burst --yes', 'bash', LEAD, [])), /hire takes no --burst/);
  });

  it("takes rules write from a team's lead alone, with its text and --yes only (W2c, T6077)", () => {
    assert.deepEqual(writerLineOf('teamrig rules write --text "- one rule" --yes', 'bash', LEAD, []), {
      kind: 'take',
      command: 'rules write',
      program: 'teamrig',
      argv: ['rules', 'write', '--text', '- one rule', '--yes'],
    });
    const refusal = (line: WriterLine): string => (line.kind === 'refuse' ? line.reason : `not refused: ${line.kind}`);
    assert.match(refusal(bash('teamrig rules write --text "- one rule" --yes')), /rules write runs through the writer for a team's lead only/);
    assert.equal(kindOf(writerLineOf('teamrig rules write --text a --team beta --yes', 'bash', LEAD, [])), 'refuse', "another team's rules");
    assert.equal(kindOf(writerLineOf('teamrig rules keep a.md:1 --rule 1 --wins local --yes', 'bash', LEAD, [])), 'refuse', 'the other rules commands stay off');
  });

  it('says why and what to run instead', () => {
    const line = bash('teamrig add --title a; ls');
    assert.equal(line.kind, 'refuse');
    assert.match(line.kind === 'refuse' ? line.reason : '', /sandbox writer: .*run teamrig alone on its line/);
  });
});

describe('bootstrapLineOf (W2, D4)', () => {
  const refusal = (line: WriterLineOf<BootstrapTake>): string => (line.kind === 'refuse' ? line.reason : `not refused: ${line.kind}`);

  it('takes team create of one new top-level team on this folder, naming the team it makes', () => {
    assert.deepEqual(bootstrapLineOf('teamrig team create web --sessions lead,ui', 'bash', []), {
      kind: 'take',
      command: 'team create',
      program: 'teamrig',
      argv: ['team', 'create', 'web', '--sessions', 'lead,ui'],
      team: 'web',
    });
    const dry = bootstrapLineOf(`${KIT_PATH} team create --lead boss --dry-run web --sessions boss,ui`, 'bash', [KIT_PATH]);
    assert.equal(dry.kind === 'take' ? dry.team : refusal(dry), 'web', 'a switch and a flag before the name');
  });

  it('passes a line that runs no teamrig', () => {
    assert.deepEqual(bootstrapLineOf('git status', 'bash', []), { kind: 'pass' });
  });

  it('passes a run that only prints the version or the help, so a new user reads them before making a team (T6198)', () => {
    for (const line of ['teamrig version', 'teamrig --version', 'teamrig -v', 'teamrig help', 'teamrig --help', 'teamrig set --help', 'teamrig inbox add -h', 'teamrig team create --help']) {
      assert.deepEqual(bootstrapLineOf(line, 'bash', []), { kind: 'pass' }, line);
    }
    assert.deepEqual(bootstrapLineOf(`${KIT_PATH} version`, 'powershell', [KIT_PATH]), { kind: 'pass' }, 'its resolved path');
  });

  it('refuses a --help after a flag, which may stand as its value (liar: passes any line naming --help)', () => {
    for (const line of ['teamrig add --title --help', 'teamrig who --session lead --help']) {
      assert.match(refusal(bootstrapLineOf(line, 'bash', [])), /bound to no team/, line);
    }
  });

  it('refuses every other command, which would bind an unbound tab (liar: binds for a command other than team create)', () => {
    for (const line of ['teamrig who', 'teamrig inbox read --session lead', 'teamrig add --title a', 'teamrig team split web']) {
      assert.match(refusal(bootstrapLineOf(line, 'bash', [])), /bound to no team, so through the writer it runs only team create/, line);
    }
  });

  it('refuses a parent, a project, a caller, a second name or none, and a compound line', () => {
    assert.match(refusal(bootstrapLineOf('teamrig team create web --sessions ui --parent app', 'bash', [])), /takes no --parent through the writer: .*top-level team/);
    assert.match(refusal(bootstrapLineOf('teamrig team create web --sessions ui --project /x', 'bash', [])), /takes no --project/);
    assert.match(refusal(bootstrapLineOf('teamrig team create web --sessions ui --session lead', 'bash', [])), /takes no --session/);
    assert.match(refusal(bootstrapLineOf('teamrig team create web --sessions ui --team app', 'bash', [])), /takes no --team/);
    assert.match(refusal(bootstrapLineOf('teamrig team create web other --sessions ui', 'bash', [])), /takes one team name/);
    assert.match(refusal(bootstrapLineOf('teamrig team create --sessions ui', 'bash', [])), /takes one team name/);
    assert.match(refusal(bootstrapLineOf('teamrig team create web --sessions ui && ls', 'bash', [])), /more than one plain command/);
  });
});

describe('WRITER_COMMANDS', () => {
  it("keeps each command's flags and switches within the CLI's own", () => {
    for (const [name, spec] of Object.entries(WRITER_COMMANDS)) {
      const flags = COMMAND_FLAGS[name];
      const switches = COMMAND_SWITCHES[name];
      assert.ok(flags !== undefined && switches !== undefined, `${name} is a CLI command`);
      assert.deepEqual(spec.flags.filter((flag) => !flags.includes(flag)), [], `${name} flags`);
      assert.deepEqual(spec.switches.filter((each) => !switches.includes(each)), [], `${name} switches`);
    }
  });

  it('names no one-word command the CLI reads as the first of two, so both read a line as the same command', () => {
    const single = Object.keys(WRITER_COMMANDS).filter((name) => !name.includes(' '));
    for (const name of single) {
      assert.deepEqual(Object.keys(COMMAND_FLAGS).filter((each) => each.startsWith(`${name} `)), [], name);
    }
  });

  it('holds no flag that names a path, and none that writes to GitHub or as another sender (C1, C5)', () => {
    const all = Object.values(WRITER_COMMANDS).flatMap((spec) => spec.flags);
    for (const flag of ['issue', 'issue-body', 'issue-repo', 'from', 'file', 'note-file', 'body-file', 'out', 'project', 'home', 'host']) {
      assert.equal(all.includes(flag), false, flag);
    }
  });

  it('holds no command or flag that sets open.restriction: the keys stay the user\'s, and team create pins only its caller\'s own (E6)', () => {
    for (const command of ['config set', 'config', 'session add', 'launch']) {
      assert.equal(Object.hasOwn(WRITER_COMMANDS, command), false, command);
    }
    for (const [name, spec] of Object.entries(WRITER_COMMANDS)) {
      const words = [...spec.flags, ...spec.switches];
      for (const word of ['sandbox', 'approval', 'network', 'restriction', 'set', 'unset']) {
        assert.equal(words.includes(word), false, `${name} --${word}`);
      }
    }
  });
});

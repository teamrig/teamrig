import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isLoneTeamrigView, type ViewLineCall } from './teamrig-view-line.ts';

function bash(command: string): ViewLineCall {
  return { command, readings: [command], dialect: 'bash' };
}

function powershell(command: string): ViewLineCall {
  return { command, readings: [command], dialect: 'powershell' };
}

describe('isLoneTeamrigView', () => {
  it('takes a bare teamrig view line in either shell, its flags and a ~ path included', () => {
    for (const line of [
      'teamrig view ~/.teamrig/teams/app/config.json',
      "teamrig view '/kit/teams/app/exec/audit.jsonl' --lines 1-200",
      'teamrig view /work/app/.git/local-ci --grep push',
    ]) {
      assert.equal(isLoneTeamrigView(bash(line)), true, line);
    }
    assert.equal(isLoneTeamrigView(powershell('teamrig view C:\\Users\\me\\.teamrig\\teams\\app\\config.json --lines 1-50')), true);
  });

  it('refuses a line that writes what view prints: a redirection or a pipe into a writer', () => {
    for (const line of ['teamrig view /kit/x > out.txt', 'teamrig view /kit/x 2>&1', 'teamrig view /kit/x | tee out.txt', 'teamrig view /kit/x >> /kit/x']) {
      assert.equal(isLoneTeamrigView(bash(line)), false, line);
    }
    for (const line of ['teamrig view C:\\kit\\x | Set-Content out.txt', 'teamrig view C:\\kit\\x > out.txt', 'teamrig view C:\\kit\\x *> out.txt']) {
      assert.equal(isLoneTeamrigView(powershell(line)), false, line);
    }
  });

  it('refuses a second command, however it is joined', () => {
    for (const line of ['teamrig view /kit/x; rm -rf /kit', 'teamrig view /kit/x && rm /kit/x', 'teamrig view /kit/x || true', 'teamrig view /kit/x &', 'teamrig view /kit/x\nrm /kit/x']) {
      assert.equal(isLoneTeamrigView(bash(line)), false, JSON.stringify(line));
    }
    assert.equal(isLoneTeamrigView(powershell('teamrig view C:\\kit\\x; Remove-Item C:\\kit\\x')), false);
  });

  it('refuses a program named by a path, which may be a script the session wrote', () => {
    for (const line of ['/usr/local/bin/teamrig view /kit/x', './teamrig view /kit/x', 'bin/teamrig view /kit/x', 'teamrig.cmd view /kit/x']) {
      assert.equal(isLoneTeamrigView(bash(line)), false, line);
    }
    assert.equal(isLoneTeamrigView(powershell('C:\\tools\\teamrig.ps1 view C:\\kit\\x')), false);
    assert.equal(isLoneTeamrigView(powershell("'teamrig' view C:\\kit\\x")), false, 'a quoted head is a string, not a program');
  });

  it('refuses a word only known when the line runs', () => {
    for (const line of ['$T view /kit/x', 'teamrig $V /kit/x', 'teamrig view "$P"', 'teamrig view $(cat list)', 'teamrig view `cat list`', 'teamrig view /kit/{a,b}']) {
      assert.equal(isLoneTeamrigView(bash(line)), false, line);
    }
    assert.equal(isLoneTeamrigView(powershell('teamrig view $env:USERPROFILE\\.teamrig\\x')), false);
  });

  it('refuses a subshell, a substitution, an assignment before it, stdin and another teamrig command', () => {
    for (const line of [
      '(teamrig view /kit/x)',
      'echo $(teamrig view /kit/x)',
      'X=1 teamrig view /kit/x',
      'teamrig view /kit/x <<EOF\nbody\nEOF',
      'teamrig view /kit/x <<< text',
      'teamrig list',
      'teamrig',
      'teamrig view "/kit/x',
    ]) {
      assert.equal(isLoneTeamrigView(bash(line)), false, JSON.stringify(line));
    }
  });

  it('takes a line only when every reading the shell may run is a lone view line', () => {
    const lone = 'teamrig view /kit/x';
    assert.equal(isLoneTeamrigView({ command: lone, readings: [lone, 'teamrig view /kit/x; rm /kit/x'], dialect: 'bash' }), false);
    assert.equal(isLoneTeamrigView({ command: lone, readings: [lone, 'teamrig view /kit/y'], dialect: 'bash' }), true);
  });

  it('reads the line as written when the call carries no readings, and nothing when it carries no line', () => {
    assert.equal(isLoneTeamrigView({ command: 'teamrig view /kit/x', readings: [], dialect: 'bash' }), true);
    assert.equal(isLoneTeamrigView({ command: 'teamrig view /kit/x > o', readings: [], dialect: 'bash' }), false);
    assert.equal(isLoneTeamrigView({ command: undefined, readings: [], dialect: 'bash' }), false);
  });
});

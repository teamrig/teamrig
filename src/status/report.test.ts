import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { StepResult } from '../install/steps.ts';
import { statusLines, statusProblems, statusSummary, type StatusReport, type StatusTeam } from './report.ts';

const NODE_OK: StepResult = { id: 'node', title: 'Node.js', state: { kind: 'ok', detail: 'Node.js 22' } };
const CLI_OK: StepResult = { id: 'cli', title: 'the teamrig command on PATH', state: { kind: 'ok', detail: '/opt/teamrig/bin/teamrig' } };
const OK: readonly StepResult[] = [
  NODE_OK,
  CLI_OK,
  { id: 'team', title: 'a team whose config loads', state: { kind: 'ok', detail: 'team web' } },
];
const NO_CLI: StepResult = { id: 'cli', title: 'the teamrig command on PATH', state: { kind: 'missing', detail: 'no teamrig on PATH', fix: 'start a new session' } };
const NO_GIT: StepResult = { id: 'git', title: 'git on PATH', state: { kind: 'missing', detail: 'no git on PATH', fix: 'install git' } };
const NO_TEAM_STEP: StepResult = { id: 'team', title: 'a team whose config loads', state: { kind: 'missing', detail: 'no team found from here', fix: 'teamrig team create' } };
const LEAD: StatusTeam = { kind: 'team', team: 'web', seat: { kind: 'bound', id: 'lead', session: 'lead', lead: true } };

function report(team: StatusTeam, install: readonly StepResult[] = OK, setup: readonly StepResult[] = []): StatusReport {
  return { version: '0.5.0', host: 'Codex CLI', team, install, setup };
}

describe('statusSummary (T6213)', () => {
  it('says all is well in one line: version, AI CLI, team, seat', () => {
    assert.equal(statusSummary(report(LEAD), 'teamrig'), 'teamrig 0.5.0 active · Codex CLI · team web · you are the lead · all checks pass');
  });

  it("names a member's session", () => {
    const member: StatusTeam = { kind: 'team', team: 'web', seat: { kind: 'bound', id: 'api', session: 'api', lead: false } };
    assert.equal(statusSummary(report(member), 'teamrig'), 'teamrig 0.5.0 active · Codex CLI · team web · you are api · all checks pass');
  });

  it('leaves the seat out where it is unknown, as doctor in a plain terminal', () => {
    assert.equal(statusSummary(report({ kind: 'team', team: 'web', seat: { kind: 'unknown' } }), 'teamrig'), 'teamrig 0.5.0 active · Codex CLI · team web · all checks pass');
  });

  it('tells a project with no team how to start one, and never counts the missing team as a problem', () => {
    assert.equal(statusSummary(report({ kind: 'none' }, [NODE_OK, CLI_OK, NO_TEAM_STEP]), 'teamrig'), 'teamrig 0.5.0 active · Codex CLI · no team yet: ask "Set up a team to ..." · all checks pass');
  });

  it('names the first problem with its fix, and doctor for the rest', () => {
    assert.equal(statusSummary(report(LEAD, [NO_GIT, NO_CLI]), 'teamrig'), 'teamrig 0.5.0 active · Codex CLI · team web · you are the lead · 2 problem(s): no git on PATH; fix: install git; 1 more: teamrig doctor');
  });

  it('names an unbound tab with how to bind it', () => {
    const line = statusSummary(report({ kind: 'team', team: 'web', seat: { kind: 'unbound' } }), 'teamrig');
    assert.equal(line, 'teamrig 0.5.0 active · Codex CLI · team web · 1 problem(s): this tab is no session of team web; fix: say which session this tab is: teamrig inbox read --session <id>');
  });

  it("sends a team pointer that cannot be read to doctor", () => {
    assert.equal(statusSummary(report({ kind: 'broken', problem: '.teamrig is not JSON' }), 'teamrig'), "teamrig 0.5.0 active · Codex CLI · 1 problem(s): this project's team pointer cannot be read: .teamrig is not JSON; fix: teamrig doctor");
  });

  it('never says all checks pass when a probe could not tell', () => {
    const unknown: StepResult = { id: 'cli', title: 'the teamrig command on PATH', state: { kind: 'unknown', why: 'the probe ran past 2000 ms' } };
    assert.equal(statusSummary(report(LEAD, [unknown]), 'teamrig'), 'teamrig 0.5.0 active · Codex CLI · team web · you are the lead · 1 check(s) could not tell: teamrig doctor');
  });
});

describe('statusLines', () => {
  it('opens with the summary, then a line per problem with its fix', () => {
    const shown = report(LEAD, [NO_GIT, NO_CLI]);
    assert.deepEqual(statusLines(shown, 'teamrig'), [
      `STATUS ${statusSummary(shown, 'teamrig')}`,
      '  PROBLEM no git on PATH; fix: install git',
      '  PROBLEM no teamrig on PATH; fix: start a new session',
    ]);
  });

  it('is the summary alone when all is well', () => {
    assert.deepEqual(statusLines(report(LEAD), 'teamrig'), [`STATUS ${statusSummary(report(LEAD), 'teamrig')}`]);
  });
});

describe('statusProblems', () => {
  it('counts the team step for a team whose config does not load', () => {
    const broken: StepResult = { id: 'team', title: 'a team whose config loads', state: { kind: 'missing', detail: 'no config at /x', fix: 'teamrig team create web' } };
    assert.deepEqual(statusProblems(report({ kind: 'team', team: 'web', seat: { kind: 'unknown' } }, [broken]), 'teamrig'), [{ detail: 'no config at /x', fix: 'teamrig team create web' }]);
  });
});

describe('the setup flow in the report (T6213 slice 2)', () => {
  const BUDGET_OFF: StepResult = { id: 'budget', title: 'the daily budget on', state: { kind: 'missing', detail: 'the daily budget is off', fix: 'teamrig budget setup' } };
  const UI_UNKNOWN: StepResult = { id: 'task-ui', title: 'the task UI installed', state: { kind: 'unknown', why: 'the probe ran past 2000 ms' } };

  it('names a setup step left undone, after the install problems', () => {
    assert.deepEqual(statusProblems(report(LEAD, [NO_GIT, CLI_OK], [BUDGET_OFF]), 'teamrig'), [
      { detail: 'no git on PATH', fix: 'install git' },
      { detail: 'the daily budget is off', fix: 'teamrig budget setup' },
    ]);
  });

  it('puts an unbound tab before the setup steps', () => {
    const unbound: StatusTeam = { kind: 'team', team: 'web', seat: { kind: 'unbound' } };
    assert.deepEqual(
      statusProblems(report(unbound, OK, [BUDGET_OFF]), 'teamrig').map((problem) => problem.detail),
      ['this tab is no session of team web', 'the daily budget is off'],
    );
  });

  it('never says all checks pass when a setup probe could not tell', () => {
    assert.equal(statusSummary(report(LEAD, OK, [UI_UNKNOWN]), 'teamrig'), 'teamrig 0.5.0 active · Codex CLI · team web · you are the lead · 1 check(s) could not tell: teamrig doctor');
  });
});

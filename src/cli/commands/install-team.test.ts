import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CliHarness, TEAM, TEAM_HOME } from '../../testing/cli-harness.ts';
import { installTeam } from './install-team.ts';

describe('installTeam', () => {
  it('gives the team the run stands in, with its config and folders', async () => {
    const team = await installTeam(new CliHarness().runtime());
    assert.equal(team.why, undefined);
    if (team.why !== undefined) return;
    assert.deepEqual([team.name, team.config.sessions, team.paths.home], ['app', ['lead', 'alpha', 'bravo'], TEAM_HOME]);
  });

  it('says no team here where no pointer or variable names one', async () => {
    assert.deepEqual(await installTeam(new CliHarness(TEAM, null).runtime()), { why: 'no team here' });
  });

  it('names the pointer and its problem where the pointer names no team', async () => {
    const team = await installTeam(new CliHarness(TEAM, '{"crew": "app"}').runtime());
    assert.match(team.why ?? '', /\.teamrig\.json has no "team" text/u);
  });

  it('leaves out a found team whose config is refused, naming why, rather than failing the install', async () => {
    const team = await installTeam(new CliHarness(null).runtime());
    assert.match(team.why ?? '', /^team app is left out \(.+\)$/u);
  });
});

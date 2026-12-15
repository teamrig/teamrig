import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TeamTree, type TeamNode } from '../config/tree.ts';
import { askSourcesOf, type AskTeam } from './tree-asks.ts';

/** A team whose folder is `/kit/teams/<team>`, reviewed by `securityReviewer` when it names one. */
function teamOf(team: string, securityReviewer?: string): AskTeam {
  const home = `/kit/teams/${team}`;
  return {
    kit: { paths: { events: `${home}/state/events.jsonl`, execAudit: `${home}/exec/audit.jsonl` } },
    config: { roles: securityReviewer === undefined ? {} : { securityReviewer } },
  };
}

/** app at the root, web and ops below it, ui below web; app's alpha reviews app, web and ui, ops reviews itself. */
const TEAMS = new Map<string, AskTeam>([
  ['app', teamOf('app', 'alpha')],
  ['web', teamOf('web', 'app/alpha')],
  ['ops', teamOf('ops', 'ops1')],
  ['ui', teamOf('ui', 'app/alpha')],
]);

/** A node of the tree under `parent`, led by its lead alone. */
function nodeOf(team: string, parent: string | undefined): TeamNode {
  return { team, statedId: undefined, parent, lead: 'lead', roles: { lead: 'lead' }, sessions: ['lead'], names: new Map() };
}

const TREE = new TeamTree([nodeOf('app', undefined), nodeOf('web', 'app'), nodeOf('ops', 'app'), nodeOf('ui', 'web')]);

describe('askSourcesOf (T3143)', () => {
  it("reads every register below the team, and the exec log of the team and of each team below it that one of its sessions reviews", () => {
    assert.deepEqual(askSourcesOf({ tree: TREE, teams: TEAMS }, 'app'), {
      team: 'app',
      below: [
        { team: 'ops', events: '/kit/teams/ops/state/events.jsonl' },
        { team: 'web', events: '/kit/teams/web/state/events.jsonl' },
        { team: 'ui', events: '/kit/teams/ui/state/events.jsonl' },
      ],
      execLogs: [
        { team: 'app', path: '/kit/teams/app/exec/audit.jsonl', security: 'alpha', reviewer: 'alpha' },
        { team: 'web', path: '/kit/teams/web/exec/audit.jsonl', security: 'app/alpha', reviewer: 'alpha' },
        { team: 'ui', path: '/kit/teams/ui/exec/audit.jsonl', security: 'app/alpha', reviewer: 'alpha' },
      ],
    });
  });

  it('reads no log a team above or another team reviews, nor one with no reviewer, and nothing below a leaf', () => {
    const teams = new Map([...TEAMS, ['ui', teamOf('ui')]]);
    assert.deepEqual(askSourcesOf({ tree: TREE, teams }, 'web'), {
      team: 'web',
      below: [{ team: 'ui', events: '/kit/teams/ui/state/events.jsonl' }],
      execLogs: [],
    });
    assert.deepEqual(askSourcesOf({ tree: TREE, teams }, 'ops'), {
      team: 'ops',
      below: [],
      execLogs: [{ team: 'ops', path: '/kit/teams/ops/exec/audit.jsonl', security: 'ops1', reviewer: 'ops1' }],
    });
  });

  it('leaves out a team below with no config, and reads only its own log for a team in no tree', () => {
    const teams = new Map([...TEAMS].filter(([team]) => team !== 'web'));
    assert.deepEqual(askSourcesOf({ tree: TREE, teams }, 'app').below, [
      { team: 'ops', events: '/kit/teams/ops/state/events.jsonl' },
      { team: 'ui', events: '/kit/teams/ui/state/events.jsonl' },
    ]);
    const alone = new Map([['solo', teamOf('solo', 'solo1')]]);
    assert.deepEqual(askSourcesOf({ tree: new TeamTree([]), teams: alone }, 'solo'), {
      team: 'solo',
      below: [],
      execLogs: [{ team: 'solo', path: '/kit/teams/solo/exec/audit.jsonl', security: 'solo1', reviewer: 'solo1' }],
    });
  });
});

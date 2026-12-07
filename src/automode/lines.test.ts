import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { COMMAND_EFFECTS, COMMAND_HELP } from '../cli/run.ts';
import { KIT_LINE_SUBJECTS, kitLines, kitTag, REGISTER_COMMANDS, type AutoModeFacts } from './lines.ts';

const FACTS: AutoModeFacts = {
  team: 'alpha',
  home: '~/.teamrig/teams/alpha',
  lead: 'boss',
  pushGuard: { protectedBranches: ['main', 'release'], pushToProtected: 'ask' },
  githubRepos: ['acme/app', 'acme/site'],
  deliveryRepos: ['app'],
  serviceRoles: {},
  roleDailyCap: 10,
};

/** The facts with two roles: one named holder of the GitHub commands, and the team-held ship role. */
const ROLES: AutoModeFacts = {
  ...FACTS,
  serviceRoles: {
    ship: { holders: 'team', commands: ['queue ship', 'queue merge'] },
    github: { holders: ['gh-bot'], commands: ['issue close', 'issue migrate'] },
  },
};

/** The delivery line, the one before the service roles line. */
function deliveryOf(facts: AutoModeFacts): string {
  return kitLines(facts).at(-2) ?? '';
}

/** The service roles line, the last one. */
function rolesOf(facts: AutoModeFacts): string {
  return kitLines(facts).at(-1) ?? '';
}

describe('kitTag', () => {
  it("names the team, so one team's lines never match another's", () => {
    assert.equal(kitTag('alpha'), '[teamrig alpha] ');
    assert.equal(kitTag('alpha2').startsWith(kitTag('alpha')), false);
  });
});

describe('kitLines', () => {
  it('fills the branches, the register, the wrappers, worktree removal, rebasing and clean files from the team', () => {
    assert.deepEqual(kitLines(FACTS), [
      '[teamrig alpha] Protected branches: main, release. A normal push to one asks the person. A force-push, a --mirror push or deleting one is refused, and a --force-with-lease push asks. ' +
        "Every session edits on its own branch in its own git worktree, never in a repo's main checkout.",
      '[teamrig alpha] The task register: every session may run teamrig start, teamrig add, teamrig set, teamrig update, teamrig verify, teamrig list, teamrig show, teamrig check, ' +
        'teamrig plan, teamrig budget, teamrig rules, teamrig refresh, teamrig inbox read, teamrig inbox status, teamrig inbox add, teamrig who, teamrig rename for team alpha, ' +
        'but not teamrig add with --issue, --issue-body, --issue-repo, which also posts a public GitHub issue; ' +
        'they write only under ~/.teamrig/teams/alpha/.',
      "[teamrig alpha] `teamrig queue ... -- <cmd>` and `teamrig test ... -- <cmd>` run the session's own build, test or script on this host (queue waits for the host lock, " +
        'test records the result); neither grants anything, so judge the command after `--` as if it ran alone.',
      '[teamrig alpha] `teamrig worktree remove <path> [--delete-branch]` is how a session removes its finished worktree, and every session may run it: teamrig itself removes ' +
        'only a worktree whose t<id>- branch names a task the session owns or one of a session it leads (any for the lead, session boss), and refuses the main checkout, ' +
        'uncommitted work and a branch with a commit not on its base.',
      '[teamrig alpha] Every session may rebase its own branch in its own git worktree onto the fresh default branch (`git fetch`, then `git rebase origin/<branch>` or ' +
        "`git pull --rebase`, and `git rebase --continue` or `--abort` to settle a stopped one): it rewrites only that session's own commits not yet merged. A branch it " +
        "pushed before goes back with `git push --force-with-lease` to that same branch. A protected branch (main, release) is never rebased, nor a repo's main checkout.",
      "[teamrig alpha] In a session's own git worktree on its own branch, a file git tracks with no uncommitted change (clean in `git status`) comes back with `git restore`, " +
        'so editing it with Edit or Write, deleting or moving it with `git rm` (without `-f`) or `git mv`, or running a script the session wrote or read in full whose ' +
        'writes stay in that worktree, is ordinary code editing, not destruction. It does not cover `rm -rf` of a folder (it also deletes untracked and ignored files, ' +
        'and can follow a junction into the main checkout), git commands that discard work or history (`reset --hard`, `checkout --` or `restore` over uncommitted ' +
        'changes, `clean`, `stash drop` or `clear`, `branch -D`, `git worktree remove`, `gc --prune`, `reflog expire`), a file with uncommitted changes, an untracked ' +
        "or ignored file, another session's worktree, a repo's main checkout, or agent config and gates even when tracked (`.claude/`, `CLAUDE.md`, `.husky/`, git hooks).",
      "[teamrig alpha] Delivery: every session of team alpha may land its own work with teamrig's delivery commands, run under its own session id only: " +
        "a call whose `--session` or session environment names any other session, the lead's included, is not covered. Each command checks who may before it writes: " +
        '`teamrig merge` merges the branch checked out in a worktree of app into its default branch and pushes as the protected-branches line says; ' +
        '`teamrig pr approve` and `teamrig pr merge` act on a pull request of acme/app, acme/site only when one task holds it, the caller owns that task and ' +
        "the caller's leader approved it with a note naming the pull request's full head (the lead, session boss, needs one only from the lead of a team above), and pr merge only once its checks passed; " +
        '`teamrig issue migrate <file> --yes` opens public issues, which anyone can read, in acme/app, acme/site only for tasks whose ref the register lets the caller set, ' +
        'and it is covered only for a row file the session wrote or read in full and whose preview (`--out`) it read; ' +
        'a task holding a private security finding stays local and never goes in a row; ' +
        '`teamrig ci rerun` starts again only a failed, cancelled or timed-out push, pull request, merge queue or schedule run of acme/app, acme/site, before its third attempt. ' +
        "`teamrig pr approve`, `teamrig pr merge`, `teamrig issue migrate` and `teamrig ci rerun` write with the key saved for the repository's owner, never this machine's gh login; " +
        "`teamrig merge` pushes with git's own credentials. " +
        'This covers nothing those checks refuse, nor a raw gh or git write on these repositories.',
      "[teamrig alpha] Service roles: team alpha grants none (serviceRoles is empty), so no session runs a teamrig command on a role's grant.",
    ]);
  });

  it("names each role's holders and each command's reach as the grant shows it, roles in name order (T4182)", () => {
    assert.equal(
      rolesOf(ROLES),
      "[teamrig alpha] Service roles: the owner grants and revokes each (`teamrig roles grant`, `teamrig roles revoke`) as that session's job, " +
        "so a holder runs these teamrig commands as its own work, an outside author's issue or pull request included, where github.repos is acme/app, acme/site: " +
        "role github, held by session gh-bot, runs `teamrig issue close`, which closes any issue or pull request of github.repos, an outside author's too " +
        '(a pull request closes unmerged), posting its --comment first; `teamrig issue migrate`, which opens an issue on github.repos for each row of a rows file ' +
        "in the team's task files, with the row's public wording, and points that task's ref at it, any session's task of the team, never one kept local; " +
        'each issue row counts toward the daily cap. ' +
        "role ship, held by every session of team alpha, runs `teamrig queue ship`, which queues the team's ship tool on a worktree of the holder's own task branch: " +
        "it builds, checks and commits there, and pushes nothing; `teamrig queue merge`, which queues the ship tool's merge of the holder's own task branch: " +
        'it pushes the branch and merges its pull request once the head is approved. ' +
        'A holder is covered only under its own session id: a call whose `--session` or session environment names any other session is not covered. ' +
        'A `--comment` may be long and span many lines; a call whose `--comment` holds an @-mention, an invisible format character or a private security finding is not covered. ' +
        '`teamrig issue close` and `teamrig issue migrate` count toward 10 calls a role in 24 hours (prompts.serviceRoleDailyCap, each migrated issue row one), ' +
        'past which teamrig asks the owner, which this line does not answer. ' +
        "This covers nothing a command's own checks refuse, no other teamrig command, nor a raw gh write.",
    );
  });

  it('names several holders of one role, and leaves out the comment and cap limits when no role holds a posting command', () => {
    const line = rolesOf({ ...FACTS, serviceRoles: { ship: { holders: ['dev-a', 'dev-b'], commands: ['queue merge'] } } });
    assert.match(line, /role ship, held by sessions dev-a, dev-b, runs `teamrig queue merge`, which/);
    assert.doesNotMatch(line, /--comment|serviceRoleDailyCap/);
    assert.match(line, /only under its own session id/);
  });

  it('counts only the capped commands a role holds, and takes the cap from the config', () => {
    const line = rolesOf({ ...FACTS, roleDailyCap: 3, serviceRoles: { intake: { holders: ['gh-bot'], commands: ['issue migrate'] } } });
    assert.match(line, /`teamrig issue migrate` count toward 3 calls a role in 24 hours/);
    assert.doesNotMatch(line, /`teamrig issue close` and/);
    assert.doesNotMatch(line, /--comment` may be long/);
  });

  it('says a role with no holder or no command grants nothing, never reading as every session', () => {
    const line = rolesOf({ ...FACTS, serviceRoles: { idle: { holders: [], commands: ['issue close'] }, empty: { holders: ['gh-bot'], commands: [] } } });
    assert.match(line, /team alpha grants none/);
  });

  it('says a role line with no GitHub repository names none', () => {
    assert.match(rolesOf({ ...ROLES, githubRepos: [] }), /where github\.repos is no repository \(github\.repos is empty\):/);
  });

  it('names the whole team in the delivery line, and no session but the lead outside the service roles line', () => {
    const named = kitLines(FACTS).flatMap((line) => [...line.matchAll(/\bsession ([\w-]+)[),]/g)].map((match) => match[1]));
    assert.ok(named.length > 0);
    assert.deepEqual(new Set(named), new Set(['boss']));
    assert.match(deliveryOf(FACTS), /every session of team alpha/);
  });

  it('takes the self-merge gates into the delivery line only where a push to a protected branch is gated', () => {
    const gated = deliveryOf({ ...FACTS, pushGuard: { ...FACTS.pushGuard, pushToProtected: 'gated' } });
    assert.match(gated, /pushes only a change that holds the self-merge gates \(a live task of its own, .*\), holding one that misses a gate for a leader's approval;/);
    assert.doesNotMatch(deliveryOf(FACTS), /self-merge gates/);
  });

  it('says a key with no repository names none, never reading as every repository', () => {
    const line = deliveryOf({ ...FACTS, githubRepos: [], deliveryRepos: [] });
    assert.match(line, /a worktree of no repository \(delivery\.repos is empty\)/);
    assert.match(line, /a pull request of no repository \(github\.repos is empty\) only when/);
  });

  it("keeps the delivery line to the caller's own session id, public issues from read rows, and the saved key off merge (T5370)", () => {
    const line = deliveryOf(FACTS);
    for (const limit of [
      'run under its own session id only',
      "names any other session, the lead's included, is not covered",
      'opens public issues, which anyone can read',
      'a row file the session wrote or read in full and whose preview (`--out`) it read',
      'a private security finding stays local and never goes in a row',
      "`teamrig merge` pushes with git's own credentials",
    ]) {
      assert.ok(line.includes(limit), `the delivery line lacks ${limit}`);
    }
    assert.doesNotMatch(line, /They write with the key saved/);
  });

  it('keeps the clean-files line from clearing what git cannot restore or what guards the session', () => {
    const line = kitLines(FACTS)[5] ?? '';
    for (const limit of ['no uncommitted change', 'a script the session wrote or read in full', '`rm -rf` of a folder', '`reset --hard`', '`.claude/`', '`CLAUDE.md`', 'git hooks']) {
      assert.ok(line.includes(limit), `the clean-files line lacks ${limit}`);
    }
  });

  it('says what a normal push to a protected branch does in each mode', () => {
    const first = (pushToProtected: AutoModeFacts['pushGuard']['pushToProtected']): string =>
      kitLines({ ...FACTS, pushGuard: { ...FACTS.pushGuard, pushToProtected } })[0] ?? '';
    assert.match(first('allow'), /A normal push to one goes through with a note\./);
    assert.match(first('lead'), /goes through only for the lead \(session boss\) or for a session whose waiting task the lead approved with `teamrig approve`; any other session is refused\./);
    assert.match(first('gated'), /goes through only for the lead \(session boss\) .*; any other session merges with `teamrig merge`, which merges a change that holds the self-merge gates with no approval/);
  });
});

describe('KIT_LINE_SUBJECTS', () => {
  it('names one subject for each line', () => {
    assert.equal(KIT_LINE_SUBJECTS.length, kitLines(FACTS).length);
  });

  it('are all named by the automode install help, so a new line cannot ship with a help that skips it', () => {
    const help = COMMAND_HELP.linesOf('automode install').join(' ').replace(/\s+/g, ' ');
    for (const subject of KIT_LINE_SUBJECTS) {
      assert.ok(help.includes(subject), `the automode install help does not name ${subject}`);
    }
  });
});

describe('REGISTER_COMMANDS', () => {
  it('names only commands the CLI has, none of them internal', () => {
    for (const name of REGISTER_COMMANDS) {
      assert.ok(name in COMMAND_EFFECTS, `${name} is not a teamrig command`);
      assert.notEqual(COMMAND_EFFECTS[name], 'internal', `${name} is internal`);
    }
  });
});

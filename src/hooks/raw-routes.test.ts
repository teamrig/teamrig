import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMMAND_EFFECTS } from '../cli/run.ts';
import { runsOf } from '../package-guard/programs.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { GH_WRITE_ROUTES } from './gh-routes.ts';
import { gitRouteOf, RAW_ROUTES, rawGitHints, rawGitRefusals, type RawRoute, type RawRouteKind } from './raw-routes.ts';

/** The words of a git call after `git`; a word holding `$` is only known when it runs. */
function words(line: string): ShellWord[] {
  return line === '' ? [] : line.split(' ').map((text) => ({ text, dynamic: text.includes('$') }));
}

function runs(line: string, dialect: 'bash' | 'powershell' = 'bash'): ReturnType<typeof runsOf> {
  return runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect });
}

/** Each `teamrig <command>` a route's text names, once, in the order it names them. */
function commandsOf(route: RawRoute): string[] {
  return [...new Set([...route.route.matchAll(/`teamrig((?: [a-z][a-z-]*)+)/gu)].flatMap((match) => (match[1] === undefined ? [] : [match[1].trim()])))];
}

const GUARD: Readonly<Record<RawRouteKind, string>> = {
  'team-write': "refused on the team's repositories",
  write: 'refused',
  hint: 'passes, with a hint',
};

describe('gitRouteOf (T4639)', () => {
  it('finds the route of a git worktree call, past git’s own options', () => {
    for (const [line, call] of [
      ['worktree remove C:/w2', 'worktree remove'],
      ['-C C:/w worktree remove --force C:/w2', 'worktree remove'],
      ['worktree add -b feat/x C:/w2', 'worktree add'],
      ['-c core.longpaths=true worktree add C:/w2 feat/x', 'worktree add'],
    ] as const) {
      assert.equal(gitRouteOf(words(line))?.call, call, line);
    }
  });

  it('finds none for a call the table lacks or a word only known when it runs', () => {
    for (const line of ['worktree list', 'worktree prune', 'status', '', '$X remove C:/w2', 'worktree $OP C:/w2']) {
      assert.equal(gitRouteOf(words(line)), undefined, line);
    }
  });
});

describe('rawGitRefusals and rawGitHints (T4639)', () => {
  it('refuses a raw git worktree remove wherever the line runs it, naming teamrig worktree remove', () => {
    for (const line of ['git worktree remove C:/w2', 'git status && git -C C:/w worktree remove --force C:/w2', "bash -c 'git worktree remove C:/w2'"]) {
      const found = rawGitRefusals(runs(line));
      assert.equal(found.length, 1, line);
      assert.match(found[0] ?? '', /^`git worktree remove` has a teamrig command that does it safely; run it instead: `teamrig worktree remove <path>`/u, line);
    }
    assert.equal(rawGitRefusals(runs('git worktree remove C:/w2', 'powershell')).length, 1);
    assert.deepEqual(rawGitHints(runs('git worktree remove C:/w2')), []);
  });

  it('names one refusal for a line that removes twice', () => {
    assert.equal(rawGitRefusals(runs('git worktree remove C:/w2; git worktree remove C:/w3')).length, 1);
  });

  it('passes a raw git worktree add with a hint naming teamrig worktree add', () => {
    const line = 'git worktree add -b feat/x C:/w2 origin/main';
    assert.deepEqual(rawGitRefusals(runs(line)), []);
    const hints = rawGitHints(runs(line));
    assert.equal(hints.length, 1);
    assert.match(hints[0] ?? '', /^teamrig: for `git worktree add`, `teamrig worktree add <branch> \| --task <T id>`/u);
  });

  it('says nothing for other git calls, or a worktree word in another program', () => {
    for (const line of ['git worktree list', 'git status', 'echo git worktree remove C:/w2', 'teamrig worktree remove C:/w2']) {
      assert.deepEqual(rawGitRefusals(runs(line)), [], line);
      assert.deepEqual(rawGitHints(runs(line)), [], line);
    }
  });
});

describe('RAW_ROUTES (T4639)', () => {
  it('holds every gh write route as refused on the team’s repositories', () => {
    const gh = RAW_ROUTES.filter((route) => route.program === 'gh');
    assert.deepEqual(
      gh.map((route) => [route.call, route.route]),
      [...GH_WRITE_ROUTES],
    );
    assert.ok(gh.every((route) => route.kind === 'team-write'));
  });

  it('names at least one teamrig command in each route, each one a command the CLI has', () => {
    for (const route of RAW_ROUTES) {
      const commands = commandsOf(route);
      assert.ok(commands.length > 0, `${route.program} ${route.call}`);
      for (const command of commands) {
        assert.ok(command in COMMAND_EFFECTS, `${route.program} ${route.call}: ${command}`);
      }
    }
  });

  /** The guide's exec guard section, its lines as written. */
  function guardSection(): string {
    const guide = readFileSync(new URL('../../plugins/teamrig/skills/teamrig-guide/hooks.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    return guide.split('\n## Before a shell command: the exec guard\n')[1]?.split('\n## ')[0] ?? '';
  }

  it('is, past the gh rows, the table the guide prints under the exec guard', () => {
    const rows = guardSection()
      .split('\n')
      .filter((line) => line.startsWith('| `'));
    // gh is the GitHub connector's word, which the provider-neutral guide names only where it must (tools/ci/provider-words.ts).
    const expected = RAW_ROUTES.filter((route) => route.program !== 'gh').map(
      (route) => `| \`${route.program} ${route.call}\` | ${commandsOf(route).map((command) => `\`teamrig ${command}\``).join(', ')} | ${GUARD[route.kind]} |`,
    );
    assert.deepEqual(rows, expected);
  });

  it('names in the guide each teamrig command a gh write route names', () => {
    const section = guardSection().replace(/\s+/gu, ' ');
    for (const route of RAW_ROUTES.filter((each) => each.program === 'gh')) {
      for (const command of commandsOf(route)) {
        assert.ok(section.includes(`\`teamrig ${command}`) || section.includes(`\`${command}\``), `${route.call}: ${command}`);
      }
    }
  });
});

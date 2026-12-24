import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { descriptionOf } from '../../src/skills/lint.ts';
import { isStepId } from '../../src/features/steps.ts';
import { checkDocs, type DocFile } from './doc-check.ts';

/**
 * Every skill the plugin ships, held to what Claude Code needs to offer it: a name that matches its folder and a
 * short description that stays a plain YAML value (each session's skill list carries it on every turn), with
 * relative links and anchors that resolve. The security skill also names the commands it is about.
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SKILLS = 'plugins/teamrig/skills';
const MAX_DESCRIPTION_WORDS = 30;

const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const frontmatterOf = (text: string): string => /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';

const folders = readdirSync(join(ROOT, SKILLS), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
/** Every Markdown file of every skill, so a link into another skill's file has its anchors checked too. */
const docs: readonly DocFile[] = folders.flatMap((folder) =>
  readdirSync(join(ROOT, SKILLS, folder))
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({ path: `${SKILLS}/${folder}/${name}`, text: read(`${SKILLS}/${folder}/${name}`) })),
);

describe('the plugin skills', () => {
  it('are read from the plugin folder', () => {
    assert.ok(folders.includes('teamrig-guide') && folders.includes('security'), folders.join(', '));
  });

  for (const folder of folders) {
    describe(folder, () => {
      const path = `${SKILLS}/${folder}/SKILL.md`;
      const front = frontmatterOf(read(path));

      it('is named after its folder', () => {
        assert.equal(/^name:\s*(\S+)\s*$/m.exec(front)?.[1], folder);
      });

      it(`has a description of at most ${MAX_DESCRIPTION_WORDS} words, a plain YAML value with no ": " in it`, () => {
        const description = descriptionOf(front);
        assert.ok(description !== null, `${path} has a description`);
        const words = description.split(/\s+/).length;
        assert.ok(words <= MAX_DESCRIPTION_WORDS, `${words} words`);
        assert.doesNotMatch(description, /:\s/);
      });

      // Every host's skill list shows the description, so it names the AI CLI neutrally, never one host.
      it('has a description that names no AI CLI', () => {
        assert.doesNotMatch(descriptionOf(front) ?? '', /\bClaude\b|\bCodex\b/iu);
      });

      it('has relative links and anchors that resolve', () => {
        const report = checkDocs(docs, (target) => existsSync(join(ROOT, target)));
        assert.deepEqual(report.problems.filter((problem) => problem.path.startsWith(`${SKILLS}/${folder}/`)), []);
      });

      // A skill sends a tool's own way of doing a step to `teamrig skills step`, which refuses an id it does not know.
      it('names only registered steps for `teamrig skills step`', () => {
        const named = docs
          .filter((doc) => doc.path.startsWith(`${SKILLS}/${folder}/`))
          .flatMap((doc) => [...doc.text.matchAll(/teamrig skills\s+step\s+([a-z]+\.[a-z-]+)/gu)].map((match) => match[1] ?? ''));
        assert.deepEqual(named.filter((id) => !isStepId(id)), []);
      });
    });
  }
});

describe('the intake skill', () => {
  const skill = read(`${SKILLS}/intake/SKILL.md`);
  const text = skill.replace(/\s+/g, ' ');

  it('reads an outside diff before any checkout, and never runs one touching a guarded kind of file on this host', () => {
    for (const rule of ['Read its full diff before any checkout', 'is never checked out on this host', 'a package manifest, a lockfile', 'the host\'s instruction files or settings folder', '`teamrig skills step codehost.fetch-outside-change`']) {
      assert.ok(text.includes(rule), rule);
    }
  });

  it("relabels an outsider's issue of a maintainers' type to the outsider's type, with a comment (T6827)", () => {
    for (const rule of ['A type the contributing guide keeps for maintainers', 'is relabelled to the type an outsider asks with', 'waits for triage like any feature request']) {
      assert.ok(text.includes(rule), rule);
    }
  });

  it('takes an outside change in through the area reviews, and answers its author only once every verdict is in', () => {
    for (const rule of ['`teamrig issue intake <owner/name#n> --priority <p>`', 'answer the author only once every verdict is in', 'Best fix first']) {
      assert.ok(text.includes(rule), rule);
    }
  });

  it('sets the thread state before the words, and keeps the thread current the same day', () => {
    for (const rule of ['sets the state first and posts the words last', "`--status 'in progress' --assign <login>`", '**Each step on your side gets a comment the same day**']) {
      assert.ok(text.includes(rule), rule);
    }
  });

  it('runs a design issue: nothing taken until agreed, and a reviewer weighs the delivery plan', () => {
    for (const rule of ['no claim, assignee, branch or change request until it is agreed', 'Review the delivery plan as closely as the pick', 'ship working value early', 'pitfall (with the check that catches it)', 'time, memory, CPU, tokens, network', 'only where the subject has it', 'never a count of comments']) {
      assert.ok(text.includes(rule), rule);
    }
  });

  it('says what needs the maintainer, and moves a public security hole to a private report', () => {
    assert.ok(skill.includes('## What needs the maintainer'));
    assert.ok(text.includes('`teamrig skills step codehost.private-report`'));
  });

  it("lands a reporter's fix from a private report only as a normal change request, never from inside the report", () => {
    assert.ok(skill.includes('## A fix inside a private report'));
    for (const rule of ['`teamrig skills step codehost.private-report-fix`', 'open the fix as a normal change request on the repository', 'worded as a hardening', 'or opens none within 7 days', 'never land a fix from inside the private report']) {
      assert.ok(text.includes(rule), rule);
    }
  });

  it('picks the route by severity: low or medium public and released the same day, high or critical private until the release', () => {
    for (const rule of [
      'unsure counts as high',
      '**Low or medium: a public change request, merged and released the same day.**',
      'on a day the maintainers name',
      '**High or critical: kept off the public repository until the release.**',
      'a private repository made for that one report, never shared between reports',
      'its automation turned off',
      'the landing takes that commit, never the private branch\'s tip at the time',
      'the advisory is published after it',
    ]) {
      assert.ok(text.includes(rule), rule);
    }
  });

  it("stays generic: no repository, session or task id of teamrig's own", () => {
    assert.doesNotMatch(skill, /GeneralA6|teamrig\/teamrig|\bT\d+\b|teamrig-github|tr-[a-z]/u);
  });
});

describe('the security skill', () => {
  const skill = read(`${SKILLS}/security/SKILL.md`);

  it('names the ad-hoc runners by their commands, not just "installing"', () => {
    for (const command of ['`npx`', '`npm exec`', '`npm create`', '`pnpm dlx`', '`yarn dlx`']) {
      assert.ok(skill.includes(command), command);
    }
  });

  it('regenerates a lockfile without installing or running scripts, for npm and pnpm', () => {
    assert.ok(skill.includes('`npm install --package-lock-only --ignore-scripts`'));
    assert.ok(skill.includes('`pnpm install --lockfile-only --ignore-scripts`'));
  });

  it('scopes an override to its major', () => {
    assert.match(skill, /`"flat-cache@6": "6\.1\.13"`/);
  });

  it("holds a security fix's branch name to the hardening, as its commits are, and names it apart from a task title", () => {
    const section = skill.slice(skill.indexOf('## A security hole'));
    assert.match(section, /The fix's branch name, commit messages, pull request text, code comments and test names describe the\s+hardening/);
    assert.ok(section.includes('`teamrig worktree add <branch>`'));
  });
});

describe('the close-bug skill', () => {
  const skill = read(`${SKILLS}/close-bug/SKILL.md`);
  const steps = [...skill.matchAll(/^\d\. \*\*(.+?)\*\*/gmu)].map((match) => match[1]);

  it('runs the repro first, a test seen failing on the old code, the rerun on the installed version, and done last', () => {
    assert.deepEqual(steps, [
      'Write the repro down before the fix.',
      'A regression test that fails on the old code.',
      'Ship it, then set it verifying.',
      'Rerun the original repro on the installed version.',
      'Only then set it done.',
    ]);
  });

  it('proves the old code fails without touching the work in progress, and reopens a bug whose repro still shows', () => {
    assert.ok(skill.includes('`git show <base>:<path>`'));
    assert.ok(skill.includes('never stash, reset or check out over your own\n   work'));
    assert.ok(skill.includes('**The repro still shows after the fix**'));
  });

  it('is linked from where the guide says what done needs', () => {
    assert.ok(read(`${SKILLS}/teamrig-guide/tasks.md`).includes('[close-bug skill](../close-bug/SKILL.md)'));
  });
});

describe('the review skill', () => {
  const skill = read(`${SKILLS}/review/SKILL.md`);
  const steps = [...skill.matchAll(/^\d\. \*\*(.+?)\*\*/gmu)].map((match) => match[1]);
  const flat = skill.replace(/\s+/gu, ' ');

  it('checks relevance first, reads the change and its alerts, holds it to every line, records each finding, then gives the verdict', () => {
    assert.deepEqual(steps, [
      'Check it is still relevant.',
      'Read it whole, at one head.',
      'Read its checks and alerts.',
      'Hold it to every line.',
      'Record each finding where its next reader looks.',
      'Give the verdict.',
    ]);
  });

  it('asks whether a changed trigger can still fire, and takes a refused alert read as a finding', () => {
    assert.ok(flat.includes('**Can it still fire?**'));
    assert.ok(flat.includes('never take it as "no alerts"'));
  });

  it('records each finding on the item with links, a separate problem in its own linked issue, and the task by its ref', () => {
    for (const rule of [
      'Never only in your notes',
      'the line at the reviewed commit id, the alert, check run or log it came from',
      'open one per separate problem',
      'Link both ways',
      '`teamrig update T<n> --ref <it>`',
    ]) {
      assert.ok(flat.includes(rule), rule);
    }
  });

  it('sends a security hole to a private report before it says to comment on the change', () => {
    const hole = flat.indexOf('it goes only to a private report (`teamrig skills step codehost.private-report`)');
    const comment = flat.indexOf('**On the change**');
    assert.ok(hole >= 0 && comment >= 0);
    assert.ok(hole < comment, 'a reader who follows the steps in order would post the hole first');
  });

  it('names only steps the registry has, and no code host, so it fits every one', () => {
    const ids = [...flat.matchAll(/`teamrig skills step ([a-z.-]+)`/gu)].map((match) => match[1] ?? '');
    assert.deepEqual(ids.filter((id) => !isStepId(id)), []);
    assert.ok(ids.includes('codehost.line-link') && ids.includes('codehost.change-checks'), ids.join(', '));
    assert.doesNotMatch(skill, /\bGitHub\b|`gh |pull request|\bGitLab\b|\bJira\b/u);
  });
});

describe('the regression-check skill', () => {
  const skill = read(`${SKILLS}/regression-check/SKILL.md`);
  const steps = [...skill.matchAll(/^\d\. \*\*(.+?)\*\*/gmu)].map((match) => match[1]);

  it('names the thing, lists its dependants, what could break, a test or reason each, and carries the list', () => {
    assert.deepEqual(steps, [
      'Name the thing you change.',
      'List who depends on it.',
      'Say what could break for each.',
      'Give each a test or a reason.',
      'Carry the list with the change.',
      'Open a task for each risk left over.',
    ]);
  });

  it('walks every kind of dependant, each AI CLI and other installs included', () => {
    for (const row of [
      'Callers',
      'Files and contracts',
      'Other installs and instances',
      'Lifecycle paths',
      'Each OS',
      'Each AI CLI',
      'Other teams and users',
      'Config defaults',
    ]) {
      assert.ok(skill.includes(`   - **${row}**`), row);
    }
  });

  it('is asked for by the issue, the change request and the approval, and linked from the guide', () => {
    const link = '[regression-check skill](../regression-check/SKILL.md)';
    assert.ok(read(`${SKILLS}/write-issue/SKILL.md`).includes('- **Regressions considered**:'));
    for (const path of ['write-issue', 'ship-change', 'approvals', 'teamrig-guide/tasks.md']) {
      const file = path.endsWith('.md') ? `${SKILLS}/${path}` : `${SKILLS}/${path}/SKILL.md`;
      assert.ok(read(file).replace(/\n\s*/gu, ' ').includes(link), path);
    }
  });
});

describe('the write-issue skill', () => {
  const skill = read(`${SKILLS}/write-issue/SKILL.md`);

  it('has the steps an issue a contributor takes alone needs, the read-back last', () => {
    const steps = [...skill.matchAll(/^## (.+)$/gmu)].map((match) => match[1]);
    assert.deepEqual(steps, [
      '1. Read what binds the work',
      '2. The whole spec in the body',
      '3. Its sections',
      '4. A goal is a parent with sub-issues',
      '5. Labels and the taker',
      '6. A design issue is talk, not a spec',
      '7. Read it back',
      'Posting',
      'On GitHub',
    ]);
  });

  it('keeps a design issue as talk: the design label, no status, assigned only to the design assignees, its own sections, agreed by the maintainer, nothing sensitive', () => {
    assert.ok(skill.includes('takes `design` and no status label: it is not work to take'));
    assert.ok(skill.includes('`designAssignees` setting), else to no one'));
    for (const section of ['Question', 'Context', 'Options', 'Proposal', 'How it is agreed']) {
      assert.ok(skill.includes(`**${section}**`), section);
    }
    assert.ok(skill.includes('no claim, branch, code or change request until it\n  is agreed'));
    assert.ok(skill.includes('a comment starting `Agreed:`'));
    assert.ok(skill.includes('private vulnerability report'));
  });

  it('asks a design for its delivery plan, its risks per milestone, its pitfalls and its performance, each only where the subject fits', () => {
    const text = skill.replace(/\s+/g, ' ');
    for (const section of ['Delivery plan', 'Tests and proof', 'Interfaces', 'Risks', 'Pitfalls', 'Performance']) {
      assert.ok(text.includes(`**${section}**`), section);
    }
    for (const rule of [
      'milestones in order, each shipping working value early with its deliverable',
      'the tasks and sub-tasks under each',
      'for each option where they differ and for each milestone',
      'each with the test or check that catches it',
      'time, memory, CPU, tokens and network',
      'leave a section out when the subject gives it nothing to say',
      'never one of the two required ones',
      'The agreed delivery plan becomes the tracking',
    ]) {
      assert.ok(text.includes(rule), rule);
    }
  });

  it("names the repository's own rule on where a change lives, and every section of the body", () => {
    assert.ok(skill.includes('`CONTRIBUTING.md`'));
    for (const section of ['Why', 'Scope', 'Out of scope', 'Deliverables', 'Constraints', 'Acceptance checks', 'What the maintainer decides', 'Review and dates', 'Starting points']) {
      assert.ok(skill.includes(`**${section}**`), section);
    }
  });

  it('replaces the body with a file, never a spec in comments, and reads the labels the repository has', () => {
    assert.ok(skill.includes('`teamrig issue edit <owner/name#n> --body-file <file>`'));
    assert.ok(skill.includes('`gh label list`'));
  });

  it("names GitHub's own commands only in its On GitHub section, so the steps fit every tracker", () => {
    const [steps = '', github = ''] = skill.split('\n## On GitHub\n');
    assert.doesNotMatch(steps, /`gh |\bGitHub\b|pull request/u);
    assert.match(github, /`gh issue list --state all/u);
  });

  it("stays generic: no repository, palette or task id of teamrig's own", () => {
    assert.doesNotMatch(skill, /GeneralA6|#[0-9a-f]{6}\b|\bT\d+\b|teamrig-github/u);
  });
});

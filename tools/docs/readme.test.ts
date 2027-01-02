import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The README is the pitch the owner approved (T4871, landed by T6206): a tagline, the hero, a quick start that links
 * the install steps in docs/guides/start-here.md, then one section per strength with its details folded away.
 */

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
const README = read('README.md');

/** The targets of the README's Markdown images and links, in order. */
const targets = (kind: 'image' | 'link'): string[] =>
  [...README.matchAll(kind === 'image' ? /!\[[^\]]*\]\(([^)\s]+)\)/g : /(?<!!)\[[^\]]*\]\(([^)\s]+)\)/g)].map((found) => found[1] ?? '');

/** The text under `heading` (its whole line), up to the next heading of the same level or higher. */
function section(heading: string): string {
  const from = README.indexOf(`\n${heading}\n`);
  assert.ok(from >= 0, `the README has a "${heading}" heading`);
  const body = README.slice(from + heading.length + 2);
  const level = heading.indexOf(' ');
  const next = new RegExp(`^#{1,${level}} `, 'm').exec(body);
  return next === null ? body : body.slice(0, next.index);
}

describe('README.md', () => {
  it('opens with the brand logo and the tagline', () => {
    assert.ok(README.startsWith('<h1 align="center"><img src="docs/images/brand/logo.svg" alt="teamrig"'));
    assert.match(README, /^<p align="center"><b>Prompts make an agent\. A rig makes a team\.<\/b><\/p>$/m);
  });

  it('tells its strengths in order, after the quick start and one early user\'s words', () => {
    assert.deepEqual(
      [...README.matchAll(/^## (.+)$/gm)].map((found) => found[1]),
      [
        'Quick start',
        'From an early user',
        'You manage. The team does the work.',
        'Meetings, not interruptions',
        'Teams that scale themselves',
        'Plans and priorities, built in',
        'Work that gets finished',
        'Agents that truly work together',
        'Fewer tokens, more done',
        'Safe by default',
        'Gets better every day',
        'Never loses its place',
        'Licence',
      ],
    );
  });

  it('shows its pictures in order: hero, your terminal, your meeting, growth, the plan, a task, teamwork, savings, guards, a skill, a reboot', () => {
    assert.deepEqual(
      targets('image'),
      ['hero', 'terminal-view', 'lead-meeting', 'growth', 'plan', 'task-flow', 'teamwork', 'savings', 'guards', 'skill', 'reboot'].map(
        (name) => `docs/images/${name}.svg`,
      ),
    );
  });

  it('gives every picture a text alternative', () => {
    for (const found of README.matchAll(/!\[([^\]]*)\]\(/g)) assert.ok((found[1] ?? '').length > 40, found[0]);
  });

  it('puts text before every picture, never a picture straight under its heading', () => {
    const lines = README.split('\n');
    lines.forEach((line, at) => {
      if (!line.startsWith('![')) return;
      const before = lines.slice(0, at).filter((text) => text.trim() !== '').at(-1) ?? '';
      assert.doesNotMatch(before, /^#/, `${line.slice(0, 60)}... sits straight under "${before}"`);
    });
  });

  it('starts a reader in a few steps: the install lines, then one ask for a team, then teamrig doctor (T6347)', () => {
    const quick = section('## Quick start');
    assert.match(quick, /```sh\nclaude plugin marketplace add teamrig\/teamrig\nclaude plugin install teamrig@teamrig\n```/, 'the Claude Code lines a clean profile proved');
    assert.match(quick, /On Windows, add teamrig-pane[^\n]*\n\n```sh\nclaude plugin marketplace add teamrig\/ui\nclaude plugin install teamrig-pane@teamrig-pane\n```/, 'teamrig-pane only on Windows');
    assert.match(quick, /node Downloads\/install-teamrig\.ts --host codex-cli --yes/, 'the route for an AI CLI with no teamrig plugin');
    assert.ok(quick.includes('](docs/guides/start-here.md#what-the-install-file-does)'), 'links what each install step writes');
    assert.match(quick, /```text\nSet up a team to <what you want done>\.\n```/);
    assert.match(quick, /`teamrig doctor`/);
    assert.match(quick, /<!-- Until `npx teamrig install` ships \(T6211\)/, 'marks where the one install command goes');
  });

  it('walks a person through install, a check that teamrig runs, then the ask, in that order (T7634)', () => {
    const quick = section('## Quick start');
    const steps = ['**1. Install.**', '**2. Check it is running.**', '**3. Ask for a team.**'].map((step) => quick.indexOf(step));
    assert.ok(steps.every((at) => at >= 0), 'names the three steps');
    assert.deepEqual([...steps].sort((a, b) => a - b), steps, 'in order');
    const check = quick.slice(steps[1], steps[2]);
    assert.match(check, /run `teamrig doctor`/);
    assert.match(check, /`STATUS teamrig <version> active`/, "quotes the doctor's first line when teamrig runs");
    assert.ok(check.includes('](docs/guides/start-here.md#check-it-is-running)'), 'links the full check');
    assert.match(quick, /starts with `PASS`[^]*starts with `FAILED`/, "says what the install's last line means");
  });

  it("names Antigravity's host word beside the install line, so its user does not copy it as codex (T6374)", () => {
    const quick = section('## Quick start');
    const command = 'node Downloads/install-teamrig.ts --host codex-cli --yes';
    const at = quick.indexOf(command);
    assert.ok(at >= 0, command);
    const before = quick.slice(0, quick.lastIndexOf('```sh', at)).trimEnd();
    const paragraph = before.slice(before.lastIndexOf('\n\n'));
    assert.match(paragraph, /`--host antigravity-cli` for Antigravity/, command);
  });

  it('gives no hand-run setup skills step, as the install script gives each host its skills (T5641)', () => {
    const quick = section('## Quick start');
    assert.doesNotMatch(quick, /teamrig setup skills/);
    assert.match(quick, /It gives your AI CLI teamrig's hooks and skills/);
  });

  it('links the documentation, the features, the licence and contributing', () => {
    const links = targets('link');
    for (const path of ['docs/guides/start-here.md', 'docs/features.md', 'LICENSE', 'NOTICE', 'TRADEMARKS.md', 'CONTRIBUTING.md']) {
      assert.ok(links.includes(path), path);
    }
  });

  it('draws no pictographs (emoji)', () => {
    assert.doesNotMatch(README, /\p{Extended_Pictographic}/u);
  });
});

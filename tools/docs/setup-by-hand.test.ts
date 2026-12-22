import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CONFIG_VERSION } from '../../src/config/types.ts';
import { readDeclarations } from '../../src/composition/loader.ts';

/**
 * docs/setup-by-hand.md is the page for a person who writes a team's two files themselves. Since T7634 it reads for a
 * person first, with a way to start a session on every AI CLI teamrig installs on and a check that the team is there,
 * and holds the same steps for an AI CLI to follow in a closed box.
 */

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
const PAGE = read('docs/setup-by-hand.md');

/** Every AI CLI teamrig ships an adapter for, as its declaration names it. */
const HOSTS = (await readDeclarations()).hosts.flatMap((load) => (load.kind === 'loaded' ? [load.value] : []));

/**
 * The program each installable AI CLI starts with, by host id: each adapter's `PROGRAM` in its launch-args.ts, which
 * a docs spec cannot import without reaching into an adapter. OpenCode is left out: it is not installable yet.
 */
const PROGRAMS: Readonly<Record<string, string>> = { 'claude-code': 'claude', 'codex-cli': 'codex', 'antigravity-cli': 'agy' };
const NOT_INSTALLABLE = ['opencode'];

/** The text under `heading` (its whole line), up to the next heading of the same level or higher. */
function section(heading: string): string {
  const from = PAGE.indexOf(`\n${heading}\n`);
  assert.ok(from >= 0, `setup-by-hand.md has a "${heading}" heading`);
  const body = PAGE.slice(from + heading.length + 2);
  const level = heading.indexOf(' ');
  const next = new RegExp(`^#{1,${level}} `, 'm').exec(body);
  return next === null ? body : body.slice(0, next.index);
}

describe('docs/setup-by-hand.md', () => {
  it('sends a person to the plain-words setup before the steps by hand (T7634)', () => {
    const intro = PAGE.slice(0, PAGE.indexOf('\n## '));
    assert.match(intro, /\]\(guides\/start-here\.md#your-first-team\)/);
  });

  it('starts a named session on every AI CLI teamrig installs on, on both shells (T7634)', () => {
    assert.deepEqual(
      HOSTS.map((host) => host.id).filter((id) => !NOT_INSTALLABLE.includes(id)),
      Object.keys(PROGRAMS),
      'every installable host has its program here',
    );
    const steps = section('## The steps');
    for (const host of HOSTS) {
      const program = PROGRAMS[host.id];
      if (program === undefined) continue;
      assert.ok(
        steps.includes(`| ${host.name} | \`TEAMRIG_SESSION=web ${program}\` | \`$env:TEAMRIG_SESSION='web'; ${program}\` |`),
        `a start line for ${host.name}`,
      );
    }
  });

  it('writes the config at the version teamrig writes now', () => {
    assert.ok(section('## The steps').includes(`{ "configVersion": ${CONFIG_VERSION}, "sessions": [`), `configVersion ${CONFIG_VERSION}`);
  });

  it("checks the team is there by the doctor's STATUS line (T7634)", () => {
    const steps = section('## The steps');
    assert.match(steps, /`teamrig doctor` prints a first line such as\n {3}`STATUS teamrig <version> active · <AI CLI> · team <team> · you are web · all checks pass`/);
    assert.match(steps, /`problem\(s\): <what>; fix: <how>`/);
  });

  it('holds the steps for an AI CLI in a closed box, which never runs the permissions install itself (T7634)', () => {
    const steps = section('## The steps');
    const box = steps.indexOf('<details><summary>Steps for your AI CLI</summary>');
    assert.ok(box > 0, 'a closed "Steps for your AI CLI" box after the text a person reads');
    assert.ok(steps.slice(box).includes('</details>'), 'its box closes');
    assert.match(steps.slice(box), /Never run `teamrig automode install --yes` yourself/);
    assert.doesNotMatch(PAGE, /<details open/);
  });
});

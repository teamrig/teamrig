import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { verdictLines } from '../../src/cli/commands/install.ts';
import { HOST_ADAPTERS } from '../../src/composition/adapters.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { isSettingsWriter } from '../../src/core/settings-writers.ts';
import { isRecord, stringField } from '../lib/guards.ts';
import { MARKETPLACE, readCatalog } from '../lib/marketplace.ts';

/**
 * docs/guides/start-here.md holds the install steps (T6206): the README's quick start links its Install section, so
 * the plugin commands, the one-file install for other AI CLIs and the versions needed live here, once. Since T7634 it
 * reads for a person first, one section per AI CLI with a way to check teamrig runs, and holds the same steps for an
 * AI CLI to follow in closed boxes.
 */

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
const PAGE = read('docs/guides/start-here.md');
const RAW_INSTALL = 'https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts';
const MACHINE_STEPS = '<details><summary>Steps for your AI CLI</summary>';
const CHECK_LINK = '](#check-it-is-running)';

/** Every AI CLI teamrig ships an adapter for, as its declaration names it: a new one fails the spec until it has a section. */
const HOSTS = (await readDeclarations()).hosts.flatMap((load) => (load.kind === 'loaded' ? [load.value] : []));

/** The name a host's declaration gives it, by its id. */
function nameOf(id: string): string {
  const host = HOSTS.find((declaration) => declaration.id === id);
  assert.ok(host !== undefined, `a host adapter ${id}`);
  return host.name;
}

/** The AI CLIs the install file sets up, with the `--host` word their section tells a person to type. */
const INSTALL_FILE_HOSTS = [
  { name: nameOf('codex-cli'), host: 'codex-cli' },
  { name: nameOf('antigravity-cli'), host: 'antigravity-cli' },
] as const;
const CLAUDE_CODE = nameOf('claude-code');
const OPENCODE = nameOf('opencode');

/** The text under `heading` (its whole line), up to the next heading of the same level or higher. */
function section(heading: string): string {
  const from = PAGE.indexOf(`\n${heading}\n`);
  assert.ok(from >= 0, `start-here.md has a "${heading}" heading`);
  const body = PAGE.slice(from + heading.length + 2);
  const level = heading.indexOf(' ');
  const next = new RegExp(`^#{1,${level}} `, 'm').exec(body);
  return next === null ? body : body.slice(0, next.index);
}

/** Each numbered step, its wrapped lines joined, of every closed box for an AI CLI in `page`. */
function machineSteps(page: string): string[] {
  const boxes = page.split(MACHINE_STEPS).slice(1).map((rest) => rest.slice(0, rest.indexOf('</details>')));
  return boxes.flatMap((box) => box.split(/^\d+\. /m).slice(1)).map((step) => step.replace(/\s+/g, ' ').trim());
}

/** Every line of every fenced block of `language` in `text`, blank lines left out. */
function blockLines(text: string, language: string): string[] {
  return [...text.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, 'g'))].flatMap((found) => (found[1] ?? '').split('\n')).filter((line) => line !== '');
}

describe('docs/guides/start-here.md', () => {
  it("installs every plugin this repo ships, by the marketplace catalog's names, and teamrig-pane", () => {
    const lines = blockLines(section('### Claude Code'), 'sh');
    const text = read(MARKETPLACE);
    const catalog: unknown = JSON.parse(text);
    const marketplace = isRecord(catalog) ? stringField(catalog, 'name') : undefined;
    assert.ok(marketplace !== undefined, `${MARKETPLACE} names its marketplace`);
    const shipped = readCatalog(text).plugins;
    assert.ok(shipped.length > 0, `${MARKETPLACE} lists a plugin`);
    for (const plugin of shipped) assert.ok(lines.includes(`claude plugin install ${plugin.name}@${marketplace}`), plugin.name);
    assert.ok(lines.includes('claude plugin marketplace add teamrig/ui'), 'adds the teamrig-pane marketplace');
    assert.ok(lines.includes('claude plugin install teamrig-pane@teamrig-pane'), 'installs teamrig-pane');
  });

  it('gives every AI CLI teamrig has an adapter for its own install section (T7634)', () => {
    assert.deepEqual(HOSTS.map((host) => host.id), Object.keys(HOST_ADAPTERS), 'every host adapter declaration loads');
    const install = section('## Install');
    for (const host of HOSTS) {
      assert.ok(install.includes(`\n### ${host.name}\n`), `an Install section for ${host.name}`);
      assert.ok(install.includes(`| ${host.name} |`), `the Install table names ${host.name}`);
    }
  });

  it('installs Codex CLI and Antigravity CLI from the one install file of the release branch, on every system (T7634)', () => {
    for (const { name, host } of INSTALL_FILE_HOSTS) {
      const text = section(`### ${name}`);
      const run = `node Downloads/install-teamrig.ts --host ${host} --yes`;
      const windows = blockLines(text, 'powershell');
      const posix = blockLines(text, 'sh');
      assert.deepEqual(windows, ['cd ~', `Invoke-WebRequest -UseBasicParsing -OutFile Downloads/install-teamrig.ts ${RAW_INSTALL}`, run], `${name}: the Windows lines`);
      assert.deepEqual(posix, ['cd ~', `curl -fsSL --create-dirs -o Downloads/install-teamrig.ts ${RAW_INSTALL}`, run], `${name}: the macOS and Linux lines`);
    }
    assert.ok(section('### Codex CLI').includes(`(${RAW_INSTALL})`), 'links the install file for a browser download');
  });

  it("quotes the install's passing last line as the install prints it, and says what a FAILED one means (T7631)", () => {
    const [pass] = verdictLines([], true);
    assert.ok(pass !== undefined, 'a writing run that passed prints a verdict');
    const quoted = pass.replace(/^PASS teamrig \S+ /, 'PASS teamrig <version> ');
    const codex = section('### Codex CLI');
    assert.ok(codex.includes(`\`${quoted}\``), `quotes: ${quoted}`);
    const [failed] = verdictLines(['hooks'], true);
    assert.match(failed ?? '', /^FAILED /);
    assert.match(codex, /A line that starts with `FAILED`: teamrig is not set up/);
    assert.match(codex, /`BY HAND`/);
  });

  it('says OpenCode cannot be installed yet, so no one follows a route that is not built', () => {
    assert.match(section(`### ${OPENCODE}`).trim(), /^Not installable yet\./);
  });

  it('sends every install route to the check that teamrig runs, which reads the doctor STATUS line (T7634)', () => {
    for (const name of [CLAUDE_CODE, ...INSTALL_FILE_HOSTS.map((host) => host.name)]) {
      assert.ok(section(`### ${name}`).includes(CHECK_LINK), `${name} links Check it is running`);
    }
    const check = section('## Check it is running');
    assert.deepEqual(blockLines(check, 'sh'), ['teamrig doctor']);
    assert.match(check, /`STATUS teamrig <version> active · <AI CLI> · no team yet: ask "Set up a team to \.\.\." · all checks pass`/);
    assert.match(check, /`STATUS \.\.\. · 1 problem\(s\): <what>; fix: <how>`/);
    assert.match(check, /`teamrig: command not found`/, 'the sign of a plain AI CLI on macOS and Linux');
    assert.match(check, /`The term 'teamrig' is not recognized`/, 'the sign of a plain AI CLI on Windows');
  });

  it('holds each step for an AI CLI in a closed box under it, after the text a person reads (T7634)', () => {
    for (const heading of [`### ${CLAUDE_CODE}`, ...INSTALL_FILE_HOSTS.map((host) => `### ${host.name}`), '## Check it is running', '## Your first team', '## Troubleshooting']) {
      const text = section(heading);
      const box = text.indexOf(MACHINE_STEPS);
      assert.ok(box > 0, `${heading} has a closed "Steps for your AI CLI" box`);
      assert.ok(text.slice(box).includes('</details>'), `${heading}: its box closes`);
    }
    assert.doesNotMatch(PAGE, /<details open/, 'every box starts closed');
  });

  it('has no AI CLI type a --yes line teamrig refuses from an agent: each box leaves it to the person (T7634)', () => {
    for (const command of ['install', 'kit install', 'automode install']) {
      assert.ok(isSettingsWriter(command), `teamrig ${command} --yes is refused where an agent runs it`);
    }
    const withYes = [PAGE, read('docs/setup-by-hand.md')].flatMap(machineSteps).filter((step) => step.includes('--yes'));
    assert.equal(withYes.length, 3, 'the install step, the troubleshooting one and the one of the setup by hand');
    for (const step of withYes) {
      assert.match(step, /^Never run .*`[^`]*--yes`.* yourself: .*teamrig refuses (it|them) from an agent\. Tell the person /);
    }
  });

  it("troubleshoots a failed install by the lines the install prints, its self-check's too (T7634, T7631)", () => {
    const text = section('## Troubleshooting');
    const [failed] = verdictLines(['hooks'], true);
    const stopped = /^(FAILED the install stopped at the )hooks( step)/.exec(failed ?? '');
    assert.ok(stopped !== null, `the failed verdict still reads: ${failed ?? ''}`);
    assert.ok(text.includes(`\`${stopped[1]}<step>${stopped[2]}\``), 'quotes the failed verdict');
    assert.match(text, /under `STEP <step>`/);
    assert.match(text, /A `FAILED` line under `STEP self-check`/);
    assert.match(text, /`teamrig automode install --yes`/);
    assert.match(text, /`\/reload-plugins`/);
    assert.ok(PAGE.includes('\n- [Troubleshooting](#troubleshooting)\n'), 'the contents list links it');
  });

  it('names only the major needs, Claude Code and Node.js, and says teamrig checks the rest', () => {
    const requirements = section('### Requirements').trim();
    assert.match(requirements, /^Claude Code 2\.1\.139 or later and Node\.js 22\.18 or later\./);
    assert.match(requirements, /teamrig checks for anything else when you set up a team and\nwhen a session starts/);
    assert.match(requirements, /Run\n`teamrig automode install --yes` once on each machine, in auto mode too: it allows the commands that touch only the\nteam's files/);
    assert.match(requirements, /\(\[permissions\]\(\.\.\/\.\.\/plugins\/teamrig\/skills\/teamrig-guide\/hooks\.md#permissions\)\)/);
    assert.match(requirements, /say when that install is missing or was wiped/, 'names the install check (T6902)');
    assert.match(requirements, /Windows and Linux: a fresh install, a\nfirst team and every hook pass on both; /, 'names the systems it is proven on (T1175, T1176)');
    assert.match(requirements, /macOS runs every test in CI,\nwith no fresh install proven on it yet/, 'says macOS has no fresh install proof (T7634)');
  });

  it('links the task pane, teamrig-pane, and names its command', () => {
    assert.match(section('### Claude Code'), /\[teamrig-pane\]\(https:\/\/github\.com\/teamrig\/ui\) and run `\/teamrig-pane`/);
  });

  it('links no README anchor, since the README holds no install steps', () => {
    assert.doesNotMatch(PAGE, /README\.md#/);
  });
});

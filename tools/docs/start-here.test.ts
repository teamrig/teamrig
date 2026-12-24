import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isRecord, stringField } from '../lib/guards.ts';
import { MARKETPLACE, readCatalog } from '../lib/marketplace.ts';
import { PANE_MARKETPLACE } from '../../src/kit/kit-marketplace.ts';
import { PANE_PLUGIN } from '../../src/update/sources.ts';

/**
 * docs/guides/start-here.md holds the install steps (T6206): the README's quick start links its Install section, so
 * the plugin commands, the one-file install for other AI CLIs and the versions needed live here, once.
 */

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
const PAGE = read('docs/guides/start-here.md');

/** The text under `heading` (its whole line), up to the next heading of the same level or higher. */
function section(heading: string): string {
  const from = PAGE.indexOf(`\n${heading}\n`);
  assert.ok(from >= 0, `start-here.md has a "${heading}" heading`);
  const body = PAGE.slice(from + heading.length + 2);
  const level = heading.indexOf(' ');
  const next = new RegExp(`^#{1,${level}} `, 'm').exec(body);
  return next === null ? body : body.slice(0, next.index);
}

describe('docs/guides/start-here.md', () => {
  it("installs every plugin this repo ships, by the marketplace catalog's names, and the task pane teamrig install docks", () => {
    const install = /```sh\n([\s\S]*?)```/.exec(section('### Claude Code'))?.[1] ?? '';
    const lines = install.split('\n').filter((line) => line !== '');
    const text = read(MARKETPLACE);
    const catalog: unknown = JSON.parse(text);
    const marketplace = isRecord(catalog) ? stringField(catalog, 'name') : undefined;
    assert.ok(marketplace !== undefined, `${MARKETPLACE} names its marketplace`);
    const shipped = readCatalog(text).plugins;
    assert.ok(shipped.length > 0, `${MARKETPLACE} lists a plugin`);
    for (const plugin of shipped) assert.ok(lines.includes(`claude plugin install ${plugin.name}@${marketplace}`), plugin.name);
    assert.ok(lines.includes(`claude plugin marketplace add ${PANE_MARKETPLACE.repository}`), "adds the pane's marketplace");
    assert.ok(lines.includes(`claude plugin install ${PANE_PLUGIN}@${PANE_MARKETPLACE.name}`), `installs ${PANE_PLUGIN}`);
  });

  it('installs any other AI CLI from the one install file of the release branch', () => {
    const other = section('### An AI CLI with no teamrig plugin');
    assert.ok(other.includes('(https://raw.githubusercontent.com/teamrig/teamrig/release/src/install/install-teamrig.ts)'));
    assert.match(other, /node Downloads\/install-teamrig\.ts --host codex-cli --yes/);
  });

  it('names only the major needs, Claude Code and Node.js, and says teamrig checks the rest', () => {
    const requirements = section('### Requirements').trim();
    assert.match(requirements, /^Claude Code 2\.1\.139 or later and Node\.js 22\.18 or later\./);
    assert.match(requirements, /teamrig checks for anything else when you set up a team and\nwhen a session starts/);
    assert.match(requirements, /Run\n`teamrig automode install --yes` once on each machine, in auto mode too: it allows the commands that touch only the\nteam's files/);
    assert.match(requirements, /\(\[permissions\]\(\.\.\/\.\.\/plugins\/teamrig\/skills\/teamrig-guide\/hooks\.md#permissions\)\)/);
    assert.match(requirements, /say when that install is missing or was wiped/, 'names the install check (T6902)');
    assert.match(requirements, /Windows and Linux: a fresh install, a\nfirst team and every hook pass on both; /, 'names the systems it is proven on (T1175, T1176)');
    assert.match(requirements, /`teamrig doctor`/, 'says how to check an install');
  });

  it('links the task pane and names its command', () => {
    assert.ok(section('### Claude Code').includes(`[${PANE_PLUGIN}](https://github.com/${PANE_MARKETPLACE.repository}) and run \`/${PANE_PLUGIN}\``));
  });

  it("names the pane's old plugin nowhere: the name stays only as its marketplace's (T7565)", () => {
    assert.doesNotMatch(PAGE, /(?<!@)\bteamrig-pane\b/);
  });

  it('links no README anchor, since the README holds no install steps', () => {
    assert.doesNotMatch(PAGE, /README\.md#/);
  });
});

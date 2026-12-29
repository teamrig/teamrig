import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ListedProcess } from '../../open/session-processes.ts';
import { cleanupCensus, DISPATCHER_SETTLE_MS, inScope, ownerText, scopeOf, type CensusInput, type CensusRow, type FolderFacts, type Owner } from './cleanup-census.ts';

const NOW = Date.parse('2030-01-08T10:00:00Z');
const EARLIER = NOW - 60 * 60_000;
const DISPATCHER = 100;
const LINE = '"C:\\node\\node.exe" C:\\kit\\dist\\cli\\main.js queue --dispatch';

function listed(pid: number, startedMs: number | undefined, over: Partial<ListedProcess['info']> = {}): ListedProcess {
  const info = { pid, parentPid: 1, name: 'node.exe', commandLine: LINE, ...over };
  return startedMs === undefined ? { info } : { info, startedMs };
}

function folder(over: Partial<FolderFacts> = {}): FolderFacts {
  return { dir: '/kit/teams/app/state/deploys/detached', teams: ['app'], named: new Set(), holders: new Set(), ...over };
}

/** The one dispatcher's row, by default an hour old and named by no folder. */
function rowOf(over: Partial<CensusInput> = {}): CensusRow | undefined {
  return cleanupCensus({ listed: [listed(DISPATCHER, EARLIER)], own: new Set(), folders: [folder()], unread: [], nowMs: NOW, ...over }).find((row) => row.pid === DISPATCHER);
}

describe('cleanupCensus', () => {
  it('calls a dispatcher no folder names stale, and no team its owner', () => {
    const row = rowOf();
    assert.deepEqual([row?.kind, row?.state, row?.owner], ['dispatcher', 'stale', { kind: 'none' }]);
  });

  it("calls one its folder names live, its folder's teams its owners", () => {
    const row = rowOf({ folders: [folder({ teams: ['web', 'app'], named: new Set([DISPATCHER]) })] });
    assert.deepEqual([row?.state, row?.owner], ['live', { kind: 'teams', teams: ['app', 'web'] }]);
  });

  it('says one holding a step holds it, named or not', () => {
    const holders = new Set([DISPATCHER]);
    assert.equal(rowOf({ folders: [folder({ holders })] })?.state, 'holds');
    assert.equal(rowOf({ folders: [folder({ holders, named: new Set([DISPATCHER]) })] })?.state, 'holds');
  });

  it("holds an unnamed one with a running child, as another kit home's dispatcher at a step", () => {
    const child = listed(101, EARLIER + 1_000, { parentPid: DISPATCHER, commandLine: 'npm test' });
    assert.equal(rowOf({ listed: [listed(DISPATCHER, EARLIER), child] })?.state, 'holds');
    const unknownStart = listed(101, undefined, { parentPid: DISPATCHER, name: 'npm', commandLine: 'npm test' });
    assert.equal(rowOf({ listed: [listed(DISPATCHER, undefined), unknownStart] })?.state, 'holds');
  });

  it('takes neither its console host nor a process older than it for a step', () => {
    const consoleHost = listed(101, EARLIER + 1_000, { parentPid: DISPATCHER, name: 'conhost.exe', commandLine: 'conhost.exe 0x4' });
    const older = listed(102, EARLIER - 1_000, { parentPid: DISPATCHER, commandLine: 'npm test' });
    assert.equal(rowOf({ listed: [listed(DISPATCHER, EARLIER), consoleHost, older] })?.state, 'stale');
  });

  it('leaves one too new to have written its record live, up to the settle time', () => {
    assert.equal(rowOf({ listed: [listed(DISPATCHER, NOW - DISPATCHER_SETTLE_MS + 1)] })?.state, 'live');
    assert.equal(rowOf({ listed: [listed(DISPATCHER, NOW - DISPATCHER_SETTLE_MS)] })?.state, 'stale');
  });

  it("leaves an unnamed one live while a team's config does not load, and names that team", () => {
    const row = rowOf({ unread: ['web'] });
    assert.equal(row?.state, 'live');
    assert.match(row?.reason ?? '', /folder of web could not be read/);
  });

  it('never offers the one the command runs under', () => {
    const row = rowOf({ own: new Set([DISPATCHER]) });
    assert.deepEqual([row?.state, row?.own], ['live', true]);
  });

  it('gives a launcher to its session, and one naming no team to none', () => {
    const script = 'node C:\\kit\\dist\\cli\\main.js';
    const rows = cleanupCensus({
      listed: [listed(20, EARLIER, { commandLine: `${script} launch alpha --team app` }), listed(21, EARLIER, { commandLine: `${script} launch beta` })],
      own: new Set(),
      folders: [],
      unread: [],
      nowMs: NOW,
    });
    assert.deepEqual(rows.map((row) => [row.pid, row.state, ownerText(row.owner)]), [[20, 'stale', 'app/alpha'], [21, 'stale', '(no team)']]);
  });
});

describe('scopeOf and inScope', () => {
  const config = { sessions: ['lead', 'sub', 'member', 'other'], roles: { lead: 'lead' }, leads: { sub: ['member'] } };
  /** The tree app > web > ui. */
  const parents: Readonly<Record<string, string>> = { web: 'app', ui: 'web' };
  const below: Readonly<Record<string, string[]>> = { app: ['web', 'ui'], web: ['ui'] };
  const tree = { parentOf: (team: string) => parents[team], descendantsOf: (team: string) => below[team] ?? [] };
  const session = (team: string, id: string): Owner => ({ kind: 'session', team, session: id });
  const folders = (...teams: string[]): Owner => ({ kind: 'teams', teams });
  const may = (caller: string, team: string, kind: CensusRow['kind'], owner: Owner): boolean => inScope({ kind, owner }, scopeOf(caller, team, config, tree));

  it("gives the root lead its team's, every team's below, and the unowned", () => {
    assert.deepEqual(
      [may('lead', 'app', 'launcher', session('app', 'other')), may('lead', 'app', 'launcher', session('ui', 'pixel')), may('lead', 'app', 'dispatcher', folders('web')), may('lead', 'app', 'dispatcher', { kind: 'none' })],
      [true, true, true, true],
    );
    assert.equal(may('lead', 'app', 'launcher', session('shop', 'api')), false);
  });

  it("gives a child team's lead its team's and those below, never the parent's or the unowned", () => {
    assert.deepEqual(
      [may('lead', 'web', 'launcher', session('ui', 'pixel')), may('lead', 'web', 'launcher', session('app', 'other')), may('lead', 'web', 'dispatcher', { kind: 'none' })],
      [true, false, false],
    );
  });

  it("gives a sub-lead its own and its group's launchers, and no dispatcher", () => {
    assert.deepEqual(
      [may('sub', 'app', 'launcher', session('app', 'sub')), may('sub', 'app', 'launcher', session('app', 'member')), may('sub', 'app', 'launcher', session('app', 'other')), may('sub', 'app', 'dispatcher', folders('app'))],
      [true, true, false, false],
    );
  });

  it("gives anyone else its own launcher alone, not a same-named session's of another team", () => {
    assert.deepEqual(
      [may('member', 'app', 'launcher', session('app', 'member')), may('member', 'app', 'launcher', session('app', 'sub')), may('member', 'app', 'launcher', session('web', 'member'))],
      [true, false, false],
    );
  });
});

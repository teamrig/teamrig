import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute, join, relative, sep } from 'node:path';
import { looseningFileOf, missingSetupOf, restrictionIssueOf, sessionStartOf, teamWriteFoldersOf, unpassedRestriction, withConfigEffort, withConfigPins } from './session-start.ts';
import type { RestrictionConfig } from '../config/types.ts';
import type { ConfigEffort, ConfigPins, PinnedStart, ProjectLoosening, SandboxSetup, SessionStart, StartRestrictions } from '../ports/host/index.ts';

describe('restrictionIssueOf', () => {
  const issue = (path: string) => ({ path, message: 'is wrong' });

  it('finds the first issue in open.restriction or the open section it hangs on (T6085 F2)', () => {
    for (const path of ['open', 'open.restriction', 'open.restriction.sandbox', 'open.restriction.sessions.alpha.network']) {
      assert.deepEqual(restrictionIssueOf([issue('launch.alpha.model'), issue(path), issue('open')]), issue(path), path);
    }
  });

  it('finds none in issues elsewhere, a sibling key with the same start included', () => {
    assert.equal(restrictionIssueOf([issue('open.teamWindow'), issue('open.restrictions'), issue(''), issue('launch')]), undefined);
    assert.equal(restrictionIssueOf([]), undefined);
  });
});

const REST = { name: 'app-alpha', resume: undefined, settingsFile: undefined, pluginDirs: [], prompt: 'Go on', writeFolders: ['/kit/teams/app/tasks'] };

const UNSET = { sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false };

describe('sessionStartOf', () => {
  it('names the model and the effort that are set, with what the start adds', () => {
    assert.deepEqual(sessionStartOf({ model: 'best', effort: 'xhigh' }, {}, REST), { ...REST, ...UNSET, model: 'best', effort: 'xhigh' });
    assert.deepEqual(sessionStartOf({ model: 'claude-opus-5-5[1m]' }, {}, REST), { ...REST, ...UNSET, model: 'claude-opus-5-5[1m]', effort: undefined });
    const resumed = { name: 'app-alpha', resume: 'abc', settingsFile: '/state/launch/alpha.settings.json', pluginDirs: ['/opt/app/teamrig'], prompt: undefined, writeFolders: [] };
    assert.deepEqual(sessionStartOf({ effort: 'low' }, {}, resumed), { ...resumed, ...UNSET, model: undefined, effort: 'low' });
  });

  it("names no model for an unset one or teamrig's own default word, which no host knows", () => {
    assert.deepEqual(sessionStartOf({}, {}, REST), { ...REST, ...UNSET, model: undefined, effort: undefined });
    assert.deepEqual(sessionStartOf({ model: 'default', effort: 'high' }, {}, REST), { ...REST, ...UNSET, model: undefined, effort: 'high' });
  });

  it('carries the sandbox and the approval the restriction sets, and neither it leaves unset', () => {
    assert.deepEqual(sessionStartOf({}, { sandbox: 'workspace-write', approval: 'on-request' }, REST), {
      ...REST,
      model: undefined,
      effort: undefined,
      sandbox: 'workspace-write',
      approval: 'on-request',
      network: undefined,
      pinsInConfig: false,
    });
    assert.deepEqual(sessionStartOf({}, { approval: 'never' }, REST), { ...REST, model: undefined, effort: undefined, sandbox: undefined, approval: 'never', network: undefined, pinsInConfig: false });
    assert.deepEqual(sessionStartOf({}, { sandbox: 'workspace-write', network: false }, REST), { ...REST, ...UNSET, model: undefined, effort: undefined, sandbox: 'workspace-write', network: false });
  });
});

describe('teamWriteFoldersOf', () => {
  const HOME = join(sep, 'kit', 'teams', 'app');
  const TASKS = join(HOME, 'tasks');

  const HANDOVER = join(HOME, 'handover');
  const own = (handover: string): string => join(handover, 'alpha');

  it("names the team's task folder and the session's own handover folder, never the team folder that holds its config, rules and state (T5989, T6412)", () => {
    const paths = { home: HOME, tasks: TASKS, handover: HANDOVER };
    assert.deepEqual(teamWriteFoldersOf(paths, own(HANDOVER)), [TASKS, own(HANDOVER)]);
    assert.ok(!teamWriteFoldersOf(paths, own(HANDOVER)).includes(paths.home));
  });

  it("grants no folder holding another session's handover or any .owner.md, wherever the config moves it (security verdict T6381)", () => {
    const handovers = [HANDOVER, join(sep, 'elsewhere', 'handover'), TASKS, join(TASKS, 'handover'), join(TASKS, 'a', 'b')];
    for (const handover of handovers) {
      const granted = teamWriteFoldersOf({ tasks: TASKS, handover }, own(handover));
      const others = [join(handover, 'alpha.owner.md'), join(handover, 'lead.owner.md'), join(handover, 'bravo', 'bravo.md'), join(handover, 'alpha.md')];
      for (const folder of granted) {
        for (const file of others) {
          const rest = relative(folder, file);
          assert.ok(isAbsolute(rest) || rest.startsWith('..'), `${folder} grants ${file}`);
        }
      }
      assert.ok(granted.includes(own(handover)), `the session's own folder in ${handover}`);
    }
  });

  it('grants no handover folder that is not one name directly inside the handover folder (T6412)', () => {
    for (const bad of [HANDOVER, HOME, join(HANDOVER, '..'), join(HANDOVER, 'alpha', 'deeper'), join(sep, 'elsewhere', 'alpha')]) {
      assert.deepEqual(teamWriteFoldersOf({ tasks: TASKS, handover: HANDOVER }, bad), [TASKS], bad);
    }
  });

  it('keeps the task folder when the handover folder only shares its name prefix', () => {
    const handover = `${TASKS}-handover`;
    assert.deepEqual(teamWriteFoldersOf({ tasks: TASKS, handover }, own(handover)), [TASKS, own(handover)]);
  });
});

describe('unpassedRestriction', () => {
  const CODEX_LIKE: StartRestrictions = { sandboxes: ['read-only', 'workspace-write', 'none'], approvals: ['on-request', 'never'] };

  it('names nothing when the restriction is unset, whatever the host passes', () => {
    assert.deepEqual(unpassedRestriction({}, undefined), []);
    assert.deepEqual(unpassedRestriction({}, CODEX_LIKE), []);
  });

  it('names nothing when the host passes each part set', () => {
    assert.deepEqual(unpassedRestriction({ sandbox: 'read-only', approval: 'never' }, CODEX_LIKE), []);
  });

  it('names each set part to a launcher that declares no restrictions, so the start fails closed', () => {
    assert.deepEqual(unpassedRestriction({ sandbox: 'read-only', approval: 'never' }, undefined), ['sandbox read-only', 'approval never']);
  });

  it('names a part the host does not list, and only that one', () => {
    assert.deepEqual(unpassedRestriction({ sandbox: 'read-only', approval: 'untrusted' }, CODEX_LIKE), ['approval untrusted']);
    assert.deepEqual(unpassedRestriction({ sandbox: 'none' }, { sandboxes: ['read-only'], approvals: [] }), ['sandbox none']);
  });

  it('names a set network to a launcher that does not pin it, on or off alike, and nothing to one that does', () => {
    assert.deepEqual(unpassedRestriction({ sandbox: 'workspace-write', network: false }, CODEX_LIKE), ['network off']);
    assert.deepEqual(unpassedRestriction({ network: true }, undefined), ['network on']);
    assert.deepEqual(unpassedRestriction({ sandbox: 'workspace-write', network: true }, { ...CODEX_LIKE, network: true }), []);
  });

  it('names a network set under any sandbox but workspace-write to a launcher that pins it, as nothing pins it there (T6085 F4)', () => {
    const PINS: StartRestrictions = { ...CODEX_LIKE, network: true };
    assert.deepEqual(unpassedRestriction({ network: false }, PINS), ['network off without sandbox workspace-write']);
    assert.deepEqual(unpassedRestriction({ approval: 'never', network: true }, PINS), ['network on without sandbox workspace-write']);
    assert.deepEqual(unpassedRestriction({ sandbox: 'read-only', network: false }, PINS), ['network off without sandbox workspace-write']);
    assert.deepEqual(unpassedRestriction({ sandbox: 'workspace-write', network: false }, PINS), []);
  });
});

describe('looseningFileOf', () => {
  const WHERE = { project: '/work/app', userHome: '/u' };
  const LOOSENING: ProjectLoosening = {
    files: (project, userHome) => [`${project}/.host/config`, `/work/.host/hooks`, `/work/.host/config`, `${userHome}/.host/own`],
    problem: (file, text) => (file.endsWith('hooks') ? 'it is a hooks file' : text.startsWith('wide') ? `it reads ${text}` : undefined),
  };
  const reader = (files: Readonly<Record<string, string>>) => {
    const asked: string[] = [];
    return { asked, read: (file: string) => (asked.push(file), Promise.resolve(files[file])) };
  };

  it('reads no file for a start with no restriction, or a host that reads none', async () => {
    const { asked, read } = reader({ '/work/app/.host/config': 'wide' });
    assert.equal(await looseningFileOf({}, LOOSENING, WHERE, read), undefined);
    assert.equal(await looseningFileOf({ sandbox: 'read-only' }, undefined, WHERE, read), undefined);
    assert.deepEqual(asked, []);
  });

  it('names the first file that loosens the start, skipping missing ones and those that loosen nothing', async () => {
    const { asked, read } = reader({ '/work/.host/config': 'wide open', '/u/.host/own': 'wide too' });
    assert.deepEqual(await looseningFileOf({ approval: 'never' }, LOOSENING, WHERE, read), { file: '/work/.host/config', problem: 'it reads wide open' });
    assert.deepEqual(asked, ['/work/app/.host/config', '/work/.host/hooks', '/work/.host/config']);
  });

  it("hands the reader each file's path, so a file that is there refuses whatever it holds, an empty one too", async () => {
    const { read } = reader({ '/work/.host/hooks': '' });
    assert.deepEqual(await looseningFileOf({ sandbox: 'read-only' }, LOOSENING, WHERE, read), { file: '/work/.host/hooks', problem: 'it is a hooks file' });
  });

  it('hands the reader only what the start pins, each part it leaves unset as undefined (T6085 F4)', async () => {
    const pinned: PinnedStart[] = [];
    const seeing: ProjectLoosening = { files: () => ['/work/.host/config'], problem: (_file, _text, start) => (pinned.push(start), undefined) };
    const team: RestrictionConfig = { approval: 'never', sessions: { alpha: { sandbox: 'none' } } };
    await looseningFileOf(team, seeing, WHERE, () => Promise.resolve(''));
    assert.deepEqual(pinned, [{ sandbox: undefined, approval: 'never', network: undefined, pinsInConfig: false }]);
  });

  it('reads each file for a network alone, and answers undefined when none loosens it', async () => {
    const { asked, read } = reader({ '/work/app/.host/config': 'narrow' });
    assert.equal(await looseningFileOf({ network: false }, LOOSENING, WHERE, read), undefined);
    assert.deepEqual(asked, ['/work/app/.host/config', '/work/.host/hooks', '/work/.host/config', '/u/.host/own']);
  });
});

describe('missingSetupOf', () => {
  const SETUP: SandboxSetup = {
    ownFile: (userHome) => `${userHome}/.host/config`,
    missing: (text, sandbox) => (sandbox === 'workspace-write' && text !== 'picked' ? 'pick a sandbox' : undefined),
  };
  const reader = (files: Readonly<Record<string, string>>) => {
    const asked: string[] = [];
    return { asked, read: (file: string) => (asked.push(file), Promise.resolve(files[file])) };
  };

  it("names the person's file and the step when it lacks what the sandbox needs, a missing file too", async () => {
    const { asked, read } = reader({});
    assert.deepEqual(await missingSetupOf({ sandbox: 'workspace-write' }, SETUP, '/u', read), { file: '/u/.host/config', step: 'pick a sandbox' });
    assert.deepEqual(asked, ['/u/.host/config']);
    assert.deepEqual(await missingSetupOf({ sandbox: 'workspace-write' }, SETUP, '/u', reader({ '/u/.host/config': 'other' }).read), { file: '/u/.host/config', step: 'pick a sandbox' });
  });

  it('answers undefined when the file holds it or the sandbox needs nothing', async () => {
    const { read } = reader({ '/u/.host/config': 'picked' });
    assert.equal(await missingSetupOf({ sandbox: 'workspace-write' }, SETUP, '/u', read), undefined);
    assert.equal(await missingSetupOf({ sandbox: 'read-only' }, SETUP, '/u', reader({}).read), undefined);
  });

  it('reads no file for a start with no sandbox, or a host that needs no setup', async () => {
    const { asked, read } = reader({});
    assert.equal(await missingSetupOf({ approval: 'never' }, SETUP, '/u', read), undefined);
    assert.equal(await missingSetupOf({ sandbox: 'workspace-write' }, undefined, '/u', read), undefined);
    assert.deepEqual(asked, []);
  });
});

describe('withConfigEffort', () => {
  const WHERE = { project: '/work/app', userHome: '/u' };
  const START: SessionStart = { ...REST, ...UNSET, model: undefined, effort: 'high' };
  const CONFIG_EFFORT: ConfigEffort = {
    ownFile: (userHome) => `${userHome}/.host/config`,
    overFiles: (project) => [`${project}/.host/config`, '/work/.host/config'],
    effortOf: (text) => /^effort=(\w+)$/u.exec(text)?.[1],
  };
  const read = (files: Readonly<Record<string, string>>) => (file: string) => Promise.resolve(files[file]);

  it("passes no effort the person's own config already gives, while no file over it sets another (T6195)", async () => {
    const files = { '/u/.host/config': 'effort=high', '/work/.host/config': 'effort=high', '/work/app/.host/config': 'model=best' };
    assert.deepEqual(await withConfigEffort(START, CONFIG_EFFORT, WHERE, read(files)), { ...START, effort: undefined });
  });

  it("passes the effort when the person's config gives another one, or none", async () => {
    assert.deepEqual(await withConfigEffort(START, CONFIG_EFFORT, WHERE, read({ '/u/.host/config': 'effort=low' })), START);
    assert.deepEqual(await withConfigEffort(START, CONFIG_EFFORT, WHERE, read({ '/u/.host/config': 'model=best' })), START);
    assert.deepEqual(await withConfigEffort(START, CONFIG_EFFORT, WHERE, read({})), START);
  });

  it('passes the effort when a file the host may load over the person\'s sets another, wherever it sits', async () => {
    for (const over of ['/work/app/.host/config', '/work/.host/config']) {
      const files = { '/u/.host/config': 'effort=high', [over]: 'effort=low' };
      assert.deepEqual(await withConfigEffort(START, CONFIG_EFFORT, WHERE, read(files)), START, over);
    }
  });

  it('leaves a start with no effort, or a host that names no config effort, as it is, reading nothing', async () => {
    const asked: string[] = [];
    const reading = (file: string) => (asked.push(file), Promise.resolve('effort=high'));
    const none: SessionStart = { ...START, effort: undefined };
    assert.equal(await withConfigEffort(none, CONFIG_EFFORT, WHERE, reading), none);
    assert.equal(await withConfigEffort(START, undefined, WHERE, reading), START);
    assert.deepEqual(asked, []);
  });
});

describe('withConfigPins', () => {
  const WHERE = { project: '/work/app', userHome: '/u' };
  const START: SessionStart = { ...REST, ...UNSET, model: undefined, effort: undefined, sandbox: 'workspace-write', network: false };
  /** A host whose own config holds the pins when it reads `pins=<network>`, matching the start's network. */
  const CONFIG_PINS: ConfigPins = {
    ownFile: (userHome) => `${userHome}/.host/config`,
    holds: (text, pinned) => pinned.sandbox === 'workspace-write' && text === `pins=${pinned.network === true}`,
  };
  /** A project file loosens a start when it sets a pinned key the start leaves to the person's config. */
  const LOOSENING: ProjectLoosening = {
    files: (project) => [`${project}/.host/project`, '/work/.host/project'],
    problem: (_file, text, pinned) => (pinned.pinsInConfig && text.includes('roots') ? 'it sets roots' : undefined),
  };
  const read = (files: Readonly<Record<string, string>>) => (file: string) => Promise.resolve(files[file]);

  it("leaves the pins to the person's own config when it holds them and no project file sets one (T6195, T6462 C1)", async () => {
    const files = { '/u/.host/config': 'pins=false', '/work/app/.host/project': 'model=best' };
    assert.deepEqual(await withConfigPins(START, CONFIG_PINS, LOOSENING, WHERE, read(files)), { ...START, pinsInConfig: true });
  });

  it("passes the pins when the person's config holds another network, none, or is not there", async () => {
    for (const own of ['pins=true', 'model=best', undefined]) {
      const files: Record<string, string> = own === undefined ? {} : { '/u/.host/config': own };
      assert.deepEqual(await withConfigPins(START, CONFIG_PINS, LOOSENING, WHERE, read(files)), START, own);
    }
    const on: SessionStart = { ...START, network: true };
    assert.deepEqual(await withConfigPins(on, CONFIG_PINS, LOOSENING, WHERE, read({ '/u/.host/config': 'pins=false' })), on);
  });

  it('passes the pins when a project file sets one of them, wherever it sits, rather than refusing the start (T6462 C2)', async () => {
    for (const over of ['/work/app/.host/project', '/work/.host/project']) {
      const files = { '/u/.host/config': 'pins=false', [over]: 'roots=/' };
      assert.deepEqual(await withConfigPins(START, CONFIG_PINS, LOOSENING, WHERE, read(files)), START, over);
    }
  });

  it('asks the host about the start as it would run, its pins left to the config', async () => {
    const seen: PinnedStart[] = [];
    const seeing: ConfigPins = { ownFile: CONFIG_PINS.ownFile, holds: (_text, pinned) => (seen.push(pinned), false) };
    await withConfigPins({ ...START, approval: 'never' }, seeing, LOOSENING, WHERE, read({ '/u/.host/config': '' }));
    assert.deepEqual(seen, [{ sandbox: 'workspace-write', approval: 'never', network: false, pinsInConfig: true }]);
  });

  it('leaves an unrestricted start, or a host that names no config pins, as it is, reading nothing', async () => {
    const asked: string[] = [];
    const reading = (file: string) => (asked.push(file), Promise.resolve('pins=false'));
    const free: SessionStart = { ...START, sandbox: undefined, network: undefined };
    assert.equal(await withConfigPins(free, CONFIG_PINS, LOOSENING, WHERE, reading), free);
    assert.equal(await withConfigPins(START, undefined, LOOSENING, WHERE, reading), START);
    assert.deepEqual(asked, []);
  });
});

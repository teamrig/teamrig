import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { DEFAULT_BUDGET, DEFAULT_BURST, DEFAULT_RUSH, DEFAULT_REPLIES,DEFAULT_CHECK_TIMEOUT_SECONDS, DEFAULT_FREEZES, DEFAULT_COMMITS, DEFAULT_PRIORITIES, DEFAULT_ISSUE_FIELDS, DEFAULT_QUEUE, DEFAULT_HIRING, DEFAULT_IDLE, DEFAULT_OPEN, DEFAULT_PERMISSIONS, DEFAULT_REFRESH, DEFAULT_REGISTER, DEFAULT_STATUS_LINE, DEFAULT_WAKE, DEFAULT_STABLE_PERIODS, DEFAULT_MEETING, DEFAULT_BRANCHES, DEFAULT_SYNC, DEFAULT_OWNER, DEFAULT_LOW_RISK_PATHS, DEFAULT_SENSITIVE_PATHS, DEFAULT_CHAT } from './defaults.ts';
import { HIRE_CAP_DROPPED, IDLE_RETIRE_DROPPED, LARGE_WINDOW_DROPPED } from './migrate.ts';
import { ADAPTER_ID } from '../plugin-api/index.ts';
import { CONFIG_LIMITS, CONNECTOR_LIMITS, GITHUB_LABEL_MAX_LENGTH, LICENSE_LIMITS, TERMINAL_HOST_LIMITS } from './limits.ts';
import { parseConfig, rawPluginDirsOf, UI_PATH_DROPPED } from './parse.ts';
import { CONFIG_VERSION, type AccountBudget, type BudgetConfig } from './types.ts';
import type { ConfigIssue } from './reader.ts';
import { shortRsaPublicKey } from '../testing/short-rsa-key.ts';

const HOST_SHA = 'a'.repeat(64);
const ROSTER = { sessions: ['alpha', 'bravo'], roles: { lead: 'alpha' } };

function paths(issues: readonly ConfigIssue[]): string[] {
  return issues.map((issue) => issue.path);
}

const PUBLIC_PEMS = {
  rsa: generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey,
  rsa1024: shortRsaPublicKey(1024),
  ec: generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey,
  p384: generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey,
  ed25519: generateKeyPairSync('ed25519').publicKey,
};

/** A fresh public key's PEM, one per kind, made once for the file. */
function publicPem(kind: keyof typeof PUBLIC_PEMS): string {
  return PUBLIC_PEMS[kind].export({ type: 'spki', format: 'pem' }).toString();
}

describe('parseConfig', () => {
  it('fills every default from a roster-only file', () => {
    const { config, issues } = parseConfig(ROSTER);
    assert.deepEqual(issues, []);
    assert.deepEqual(config.sessions, ['alpha', 'bravo']);
    assert.deepEqual(config.roles, { lead: 'alpha' });
    assert.equal(config.configVersion, 1);
    assert.equal(config.messages.maxLines, 10);
    assert.equal(config.messages.coldAfterMinutes, 60);
    assert.deepEqual(config.loops, { chainNudgeAt: 3 });
    assert.deepEqual(config.guards, { answerSeconds: 90 });
    assert.deepEqual(config.leadBoundary, { enabled: true, ownPaths: [], searchNudgeAt: 3 });
    assert.deepEqual(config.turnLog, { enabled: true, keepHours: 24 });
    assert.deepEqual(config.needsYou, { enabled: true, kinds: ['permission', 'question', 'elicitation', 'decision'], osToast: false });
    assert.deepEqual(config.meetingNotices, { enabled: true, beforeMinutes: 5, atStart: true, missedAfterMinutes: 5, osToast: true, tabToast: true, leadInbox: true });
    assert.deepEqual(config.tests, { maxFailureChars: 4000, idleStopSeconds: 600 });
    assert.deepEqual(config.steps, { backupDays: 7 });
    assert.deepEqual(config.stackCheck, { everyDays: 30 });
    assert.deepEqual(config.github, { repos: [], owners: {}, areaOwners: {}, areaPaths: {}, sessions: {}, closedDays: 14, probeSeconds: 60, statusPush: false, acceptLabel: 'teamrig', designAssignees: [], similarThreshold: 0.35, activity: true, followMax: 20, stamp: true, fields: DEFAULT_ISSUE_FIELDS });
    assert.deepEqual(config.sync, { scope: { all: false, assigned: 'team', labels: ['teamrig'] }, maxOpen: 200, maxNewPerSync: 50 });
    assert.deepEqual(config.register, DEFAULT_REGISTER);
    assert.deepEqual(config.budget, DEFAULT_BUDGET);
    assert.deepEqual(config.delivery, {
      schedule: {},
      queue: { lockTtlMinutes: 150, maxRunMinutes: 45, smallMaxRunMinutes: 10, waitMinutes: 60, memorySampleSeconds: 15, memoryFloorMb: 4096, smallReserveMb: 2048, heavyReserveMb: 2048, admission: 'pipeline', agingMinutes: 15, memoryPassMinutes: 15, perSessionRunning: 2, maxHeavyParallel: 2, maxSmallParallel: 4, heavyIdleCpuPct: 25, allCoreKinds: ['test', 'push', 'merge', 'ship'], waitOnAfter: true, afterAlertMinutes: 120 },
      wait: { pollSeconds: 30, maxMinutes: 60 },
      checkTimeoutSeconds: 20,
      passEnv: [],
      freezes: { maxMinutes: 120 },
      stablePeriods: { settleMinutes: 30, targetSettleMinutes: {}, assumedDeployMinutes: 20, minMinutes: 15 },
      branches: DEFAULT_BRANCHES,
      repos: {},
    });
    assert.deepEqual(config.pushGuard.protectedBranches, ['main', 'master']);
    assert.deepEqual(config.paths, {});
    assert.deepEqual(config.commits, DEFAULT_COMMITS);
  });

  it('requires the roster', () => {
    const { issues } = parseConfig({});
    assert.deepEqual(paths(issues), ['sessions', 'roles.lead']);
  });

  it('requires every role holder to be a session on the team', () => {
    const { config, issues } = parseConfig({ sessions: ['alpha'], roles: { lead: 'bravo', deliveryOwner: 'charlie', securityReviewer: 'delta' } });
    assert.deepEqual(paths(issues), ['roles.lead', 'roles.deliveryOwner', 'roles.securityReviewer']);
    assert.equal(config.roles.deliveryOwner, 'charlie');
    assert.equal(config.roles.securityReviewer, 'delta');
  });

  it('takes a reviewer or delivery owner of a team above as <team>/<id>, never its own team so, nor a qualified lead (T1143)', () => {
    const above = parseConfig({ sessions: ['alpha'], roles: { lead: 'alpha', deliveryOwner: 'root/po', securityReviewer: 'root/security' }, team: { id: 'web', parent: 'root' } });
    assert.deepEqual(above.issues, []);
    assert.deepEqual(above.config.roles, { lead: 'alpha', deliveryOwner: 'root/po', securityReviewer: 'root/security' });
    const own = parseConfig({ sessions: ['alpha'], roles: { lead: 'alpha', securityReviewer: 'web/alpha' }, team: { id: 'web', parent: 'root' } });
    assert.deepEqual(own.issues, [{ path: 'roles.securityReviewer', message: 'names its own team web: write the bare id' }]);
    const bad = parseConfig({ sessions: ['alpha'], roles: { lead: 'root/alpha', deliveryOwner: 'Root/po', securityReviewer: 'a/b/c' } });
    assert.deepEqual(paths(bad.issues), ['roles.lead', 'roles.deliveryOwner', 'roles.securityReviewer']);
  });

  it('leaves the optional roles out when the config does not assign them', () => {
    const { config, issues } = parseConfig({ sessions: ['alpha'], roles: { lead: 'alpha' } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.roles, { lead: 'alpha' });
  });

  it('rejects malformed and duplicate session names', () => {
    const { config, issues } = parseConfig({ sessions: ['alpha', 'Bravo', 'alpha', 7], roles: { lead: 'alpha' } });
    assert.deepEqual(paths(issues), ['sessions[1]', 'sessions[3]', 'sessions']);
    assert.deepEqual(config.sessions, ['alpha', 'alpha']);
  });

  it('keeps a name for each session and defaults to none', () => {
    assert.deepEqual(parseConfig(ROSTER).config.names, {});
    const { config, issues } = parseConfig({ ...ROSTER, names: { alpha: 'captain', bravo: 'bravo' } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.names, { alpha: 'captain', bravo: 'bravo' });
  });

  it('refuses names of strangers, malformed names, reserved names and names that are taken', () => {
    const { config, issues } = parseConfig({
      sessions: ['alpha', 'bravo', 'charlie', 'delta', 'echo'],
      roles: { lead: 'alpha' },
      names: { alpha: 'boss', bravo: 'boss', charlie: 'alpha', delta: 'Delta', echo: 'team-lead', zulu: 'z', constructor: 'c' },
    });
    assert.deepEqual(
      issues.map((issue) => `${issue.path}: ${issue.message}`),
      [
        'names.bravo: "boss" is already the name of alpha',
        'names.charlie: "alpha" is already a session id',
        'names.delta: expected a name: a lowercase letter, then lowercase letters, digits or -, at most 65 characters (got "Delta")',
        'names.echo: expected a name Claude Code does not keep for itself (main, team-lead, user, system): a message to one never reaches a session (got "team-lead")',
        'names.zulu: is not one of the sessions',
        'names.constructor: is not one of the sessions',
      ],
    );
    assert.deepEqual(config.names, { alpha: 'boss' });
  });

  it('keeps each sub-lead with its members, nested, and defaults to none', () => {
    assert.deepEqual(parseConfig(ROSTER).config.leads, {});
    const { config, issues } = parseConfig({
      sessions: ['alpha', 'bravo', 'charlie', 'delta'],
      roles: { lead: 'alpha' },
      leads: { bravo: ['charlie'], charlie: ['delta'] },
    });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.leads, { bravo: ['charlie'], charlie: ['delta'] });
  });

  it('refuses a sub-lead or member that breaks the tree, and leaves it out', () => {
    const { config, issues } = parseConfig({
      sessions: ['alpha', 'bravo', 'charlie', 'delta', 'echo'],
      roles: { lead: 'alpha' },
      leads: { alpha: ['bravo'], zulu: ['charlie'], bravo: ['alpha', 'bravo', 'zulu', 'charlie'], delta: ['charlie'], echo: [] },
    });
    assert.deepEqual(
      issues.map((issue) => `${issue.path}: ${issue.message}`),
      [
        'leads.alpha: is the lead, which leads every session no sub-lead lists; list sub-leads only',
        'leads.zulu: is not one of the sessions',
        'leads.bravo: "alpha" is the lead, which no one leads',
        'leads.bravo: "bravo" is the sub-lead itself',
        'leads.bravo: "zulu" is not one of the sessions',
        'leads.delta: "charlie" is already led by bravo; a session has one leader',
        'leads.delta: lists no member; a sub-lead leads at least one session',
        'leads.echo: lists no member; a sub-lead leads at least one session',
      ],
    );
    assert.deepEqual(config.leads, { bravo: ['charlie'] });
  });

  it('refuses a sub-lead that leads itself through its members, which breaks the cycle', () => {
    const { config, issues } = parseConfig({
      sessions: ['alpha', 'bravo', 'charlie', 'delta'],
      roles: { lead: 'alpha' },
      leads: { bravo: ['charlie'], charlie: ['delta'], delta: ['bravo'] },
    });
    assert.deepEqual(
      issues.map((issue) => `${issue.path}: ${issue.message}`),
      ['leads.bravo: leads itself through its members; a sub-lead cannot be under its own group'],
    );
    assert.deepEqual(config.leads, { charlie: ['delta'], delta: ['bravo'] });
  });

  it('keeps the launch settings of each session and defaults to none', () => {
    assert.deepEqual(parseConfig(ROSTER).config.launch, {});
    const { config, issues } = parseConfig({ ...ROSTER, launch: { alpha: { model: 'opus', effort: 'max' }, bravo: { model: 'claude-haiku-5-5' } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.launch, { alpha: { model: 'opus', effort: 'max' }, bravo: { model: 'claude-haiku-5-5' } });
  });

  it("keeps another host's model name: which names run is the host's models port, asked where a name is used", () => {
    const { config, issues } = parseConfig({ ...ROSTER, launch: { alpha: { model: 'gpt-5' }, bravo: { model: 'gemini-2.5-pro' } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.launch, { alpha: { model: 'gpt-5' }, bravo: { model: 'gemini-2.5-pro' } });
  });

  it("keeps a session's project folder, and refuses one that is relative or on more than one line", () => {
    const kept = parseConfig({ ...ROSTER, launch: { alpha: { project: '/srv/app' } } });
    assert.deepEqual(kept.issues, []);
    assert.deepEqual(kept.config.launch, { alpha: { project: '/srv/app' } });
    const { config, issues } = parseConfig({ ...ROSTER, launch: { alpha: { model: 'opus', project: 'projects/app' }, bravo: { project: '/srv/app\n/srv/web' } } });
    assert.deepEqual(
      issues.map((issue) => `${issue.path}: ${issue.message}`),
      [
        'launch.alpha.project: expected an absolute folder path, one from ~/, or the name of a repository in delivery.repos, on one line (got "projects/app")',
        'launch.bravo.project: expected an absolute folder path, one from ~/, or the name of a repository in delivery.repos, on one line (got "/srv/app\\n/srv/web")',
      ],
    );
    assert.deepEqual(config.launch, { alpha: { model: 'opus' }, bravo: {} });
  });

  it('keeps a project key naming a repository of delivery.repos, and reports and leaves out one naming none (T5943)', () => {
    const repos = { app: { mainCheckout: '~/work/app' }, web: { mainCheckout: '/srv/web' } };
    const named = parseConfig({ ...ROSTER, team: { id: 'web', project: 'web' }, launch: { alpha: { project: 'app' } }, delivery: { repos } });
    assert.deepEqual(named.issues, []);
    assert.deepEqual([named.config.team?.project, named.config.launch['alpha']?.project], ['web', 'app']);
    const unknown = parseConfig({ ...ROSTER, team: { id: 'web', project: 'docs' }, launch: { alpha: { model: 'opus', project: 'api' } }, delivery: { repos } });
    assert.deepEqual(
      unknown.issues.map((issue) => `${issue.path}: ${issue.message}`),
      ['team.project: names no repository in delivery.repos (app, web)', 'launch.alpha.project: names no repository in delivery.repos (app, web)'],
    );
    assert.deepEqual([unknown.config.team, unknown.config.launch], [{ id: 'web' }, { alpha: { model: 'opus' } }]);
    const none = parseConfig({ ...ROSTER, launch: { alpha: { project: 'app' } } });
    assert.deepEqual(none.issues.map((issue) => issue.message), ['names no repository in delivery.repos (none is set)']);
    assert.deepEqual(parseConfig({ ...ROSTER, launch: { alpha: { project: 'App' } } }).issues.map((issue) => issue.message), ['expected an absolute folder path, one from ~/, or the name of a repository in delivery.repos, on one line (got "App")']);
  });

  it("keeps a session's terminal, and refuses one teamrig has no terminal for (T5093)", () => {
    const kept = parseConfig({ ...ROSTER, launch: { alpha: { terminal: 'headless' } } });
    assert.deepEqual(kept.issues, []);
    assert.deepEqual(kept.config.launch, { alpha: { terminal: 'headless' } });
    const { config, issues } = parseConfig({ ...ROSTER, launch: { alpha: { effort: 'high', terminal: 'xterm' } } });
    assert.deepEqual(
      issues.map((issue) => `${issue.path}: ${issue.message}`),
      ['launch.alpha.terminal: expected one of auto, tmux, windows-terminal, macos-terminal, iterm2, gnome-terminal, konsole, x-terminal-emulator, headless, print (got "xterm")'],
    );
    assert.deepEqual(config.launch, { alpha: { effort: 'high' } });
  });

  it('reports launch settings of strangers and wrong models and efforts, and leaves each out', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      launch: { alpha: { model: 'opus; rm -rf /', effort: 'high' }, bravo: { model: 'sonnet', effort: 'turbo' }, zulu: { model: 'opus' }, constructor: {}, charlie: 'opus' },
    });
    assert.deepEqual(
      issues.map((issue) => `${issue.path}: ${issue.message}`),
      [
        'launch.alpha.model: expected a model name: a letter or digit, then letters, digits or . _ @ : / -, at most 100 characters (got "opus; rm -rf /")',
        'launch.bravo.effort: expected one of low, medium, high, xhigh, max (got "turbo")',
        'launch.zulu: is not one of the sessions',
        'launch.constructor: is not one of the sessions',
        'launch.charlie: expected an object, got "opus"',
      ],
    );
    assert.deepEqual(config.launch, { alpha: { effort: 'high' }, bravo: { model: 'sonnet' } });
  });

  it('reports a launch that is not an object', () => {
    const { config, issues } = parseConfig({ ...ROSTER, launch: ['alpha'] });
    assert.deepEqual(paths(issues), ['launch']);
    assert.deepEqual(config.launch, {});
  });

  it('reads messages.coldAfterMinutes, where 0 turns the cold-send hold off, and refuses a value past a day', () => {
    assert.equal(parseConfig({ ...ROSTER, messages: { coldAfterMinutes: 0 } }).config.messages.coldAfterMinutes, 0);
    const { config, issues } = parseConfig({ ...ROSTER, messages: { coldAfterMinutes: 1441 } });
    assert.deepEqual(paths(issues), ['messages.coldAfterMinutes']);
    assert.equal(config.messages.coldAfterMinutes, 60);
  });

  it('reads leadBoundary, where searchNudgeAt 0 never nudges for searches, and refuses a threshold past 50', () => {
    const own = { enabled: false, ownPaths: ['~/ops/lead'], searchNudgeAt: 0 };
    assert.deepEqual(parseConfig({ ...ROSTER, leadBoundary: own }).config.leadBoundary, own);
    const { config, issues } = parseConfig({ ...ROSTER, leadBoundary: { searchNudgeAt: 51 } });
    assert.deepEqual(paths(issues), ['leadBoundary.searchNudgeAt']);
    assert.equal(config.leadBoundary.searchNudgeAt, 3);
  });

  it('reads levels.names as auto by default, a preset or a full map, and refuses anything else with its default kept', () => {
    assert.deepEqual(parseConfig(ROSTER).config.levels, { names: 'auto' });
    assert.equal(parseConfig({ ...ROSTER, levels: { names: 'jira' } }).config.levels.names, 'jira');
    const map = {
      goal: { singular: 'Theme', plural: 'Themes' },
      feature: { singular: 'Epic', plural: 'Epics' },
      task: { singular: 'Story', plural: 'Stories' },
      subtask: { singular: 'Step', plural: 'Steps' },
    };
    const good = parseConfig({ ...ROSTER, levels: { names: map } });
    assert.deepEqual(good.issues, []);
    assert.deepEqual(good.config.levels.names, map);
    const unknown = parseConfig({ ...ROSTER, levels: { names: 'trello' } });
    assert.deepEqual(paths(unknown.issues), ['levels.names']);
    assert.match(unknown.issues[0]?.message ?? '', /one of default, youtrack, jira/);
    assert.equal(unknown.config.levels.names, 'auto');
    const partial = parseConfig({ ...ROSTER, levels: { names: { goal: map.goal } } });
    assert.deepEqual(paths(partial.issues), ['levels.names.feature', 'levels.names.task', 'levels.names.subtask']);
    assert.equal(partial.config.levels.names, 'auto');
    assert.deepEqual(paths(parseConfig({ ...ROSTER, levels: { names: 3 } }).issues), ['levels.names']);
  });

  it('reads changes.sources as known source ids, every source by default, and refuses an unknown one', () => {
    assert.deepEqual(parseConfig(ROSTER).config.changes, { sources: [] });
    assert.deepEqual(parseConfig({ ...ROSTER, changes: { sources: ['git', 'notes', 'git'] } }).config.changes.sources, ['git', 'notes']);
    const { config, issues } = parseConfig({ ...ROSTER, changes: { sources: ['git', 'jira'] } });
    assert.deepEqual(paths(issues), ['changes.sources[1]']);
    assert.match(issues[0]?.message ?? '', /one of notes, register, git/);
    assert.deepEqual(config.changes.sources, ['git']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, changes: { sources: 'auto' } }).issues), ['changes.sources']);
  });

  it('reads exec.path as absolute folders, empty by default, and refuses one against the cwd or holding a PATH separator', () => {
    assert.deepEqual(parseConfig(ROSTER).config.exec, { path: [] });
    const folders = ['C:/tools', 'D:\\bin', '/usr/bin', '\\tools'];
    assert.deepEqual(parseConfig({ ...ROSTER, exec: { path: folders } }).config.exec.path, folders);
    const { config, issues } = parseConfig({ ...ROSTER, exec: { path: ['C:/tools', 'bin', 'C:tools', 'C:/a;D:/b', '/usr/bin:/tmp'] } });
    assert.deepEqual(paths(issues), ['exec.path[1]', 'exec.path[2]', 'exec.path[3]', 'exec.path[4]']);
    assert.deepEqual(config.exec.path, ['C:/tools']);
  });

  it('reads exec.webhookEnv as a variable name, absent by default, and refuses a URL or a name with a space', () => {
    assert.equal(parseConfig(ROSTER).config.exec.webhookEnv, undefined);
    assert.equal(parseConfig({ ...ROSTER, exec: { webhookEnv: 'EXEC_WEBHOOK_URL' } }).config.exec.webhookEnv, 'EXEC_WEBHOOK_URL');
    for (const value of ['https://chat.example/api/webhooks/1/x', 'EXEC WEBHOOK', '1ST_URL', 'A'.repeat(65)]) {
      const { config, issues } = parseConfig({ ...ROSTER, exec: { webhookEnv: value } });
      assert.deepEqual(paths(issues), ['exec.webhookEnv'], value);
      assert.equal(config.exec.webhookEnv, undefined);
    }
  });

  it('reads alerts.pageWebhookEnv as a variable name and alerts.pageWebhookFile as an absolute file, both absent by default (T1757)', () => {
    const unset = parseConfig(ROSTER).config.alerts;
    assert.deepEqual(unset, { persistentFailureHours: 24 });
    const both = { pageWebhookEnv: 'PAGE_WEBHOOK_URL', pageWebhookFile: 'C:/chat/.page-webhook' };
    assert.deepEqual(parseConfig({ ...ROSTER, alerts: both }).config.alerts, { persistentFailureHours: 24, ...both });
    for (const file of ['D:\\chat\\hook.txt', '/srv/chat/hook', '\\chat\\hook']) {
      assert.equal(parseConfig({ ...ROSTER, alerts: { pageWebhookFile: file } }).config.alerts.pageWebhookFile, file);
    }
    for (const [key, value] of [
      ['pageWebhookEnv', 'https://chat.example/api/webhooks/1/x'],
      ['pageWebhookEnv', 'PAGE WEBHOOK'],
      ['pageWebhookFile', 'chat/.page-webhook'],
      ['pageWebhookFile', 'C:chat'],
      ['pageWebhookFile', 'C:/chat/a\nC:/chat/b'],
      ['pageWebhookFile', 'https://chat.example/api/webhooks/1/x'],
    ] as const) {
      const { config, issues } = parseConfig({ ...ROSTER, alerts: { [key]: value } });
      assert.deepEqual(paths(issues), [`alerts.${key}`], value);
      assert.deepEqual(config.alerts, { persistentFailureHours: 24 }, value);
    }
  });

  it("reads alerts.pageWebhookKey as the key of alerts.pageWebhookFile's file, refused without the file or as no key name (T2426)", () => {
    for (const key of ['PAGE_WEBHOOK_URL', 'page-webhook.url', '_url']) {
      const alerts = { pageWebhookFile: 'C:/secrets/secrets.yaml', pageWebhookKey: key };
      assert.deepEqual(parseConfig({ ...ROSTER, alerts }).config.alerts, { persistentFailureHours: 24, ...alerts });
    }
    const alone = parseConfig({ ...ROSTER, alerts: { pageWebhookKey: 'PAGE_WEBHOOK_URL' } });
    assert.deepEqual(alone.issues.map((issue) => [issue.path, issue.message]), [['alerts.pageWebhookKey', 'needs alerts.pageWebhookFile, the file it reads the key from']]);
    assert.deepEqual(alone.config.alerts, { persistentFailureHours: 24 });
    const badFile = parseConfig({ ...ROSTER, alerts: { pageWebhookFile: 'secrets.yaml', pageWebhookKey: 'PAGE_WEBHOOK_URL' } });
    assert.deepEqual(paths(badFile.issues), ['alerts.pageWebhookFile'], 'only the bad file is reported');
    assert.deepEqual(badFile.config.alerts, { persistentFailureHours: 24 });
    for (const key of ['PAGE WEBHOOK', '1PAGE', 'PAGE:URL', 'x'.repeat(65)]) {
      const { config, issues } = parseConfig({ ...ROSTER, alerts: { pageWebhookFile: 'C:/secrets/secrets.yaml', pageWebhookKey: key } });
      assert.deepEqual(paths(issues), ['alerts.pageWebhookKey'], key);
      assert.deepEqual(config.alerts, { persistentFailureHours: 24, pageWebhookFile: 'C:/secrets/secrets.yaml' }, key);
    }
  });

  it('reads turnLog, and refuses keeping entries under an hour or past a week', () => {
    const off = { enabled: false, keepHours: 168 };
    assert.deepEqual(parseConfig({ ...ROSTER, turnLog: off }).config.turnLog, off);
    const { config, issues } = parseConfig({ ...ROSTER, turnLog: { keepHours: 0 } });
    assert.deepEqual(paths(issues), ['turnLog.keepHours']);
    assert.equal(config.turnLog.keepHours, 24);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, turnLog: { keepHours: 169 } }).issues), ['turnLog.keepHours']);
  });

  it('flags ui.path a file still holds, as teamrig ui starts only the released UI, and reads the rest of ui (T5129)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.ui, { mode: 'terminal' });
    for (const path of ['D:\\pane\\out\\ui\\main.js', 'out/ui/main.js', 7]) {
      const { config, issues } = parseConfig({ ...ROSTER, ui: { path, mode: 'window' } });
      assert.deepEqual(paths(issues), ['ui.path'], String(path));
      assert.equal(issues[0]?.message, `is no longer read: ${UI_PATH_DROPPED}; delete it`);
      assert.deepEqual(config.ui, { mode: 'window' }, String(path));
    }
  });

  it('reads owner.proof as no adapter, 5 minutes and no pins by default (T4758)', () => {
    const { config, issues } = parseConfig(ROSTER);
    assert.deepEqual(issues, []);
    assert.deepEqual(config.owner, DEFAULT_OWNER);
    assert.deepEqual(DEFAULT_OWNER, { proof: { adapter: 'none', ttlSeconds: 300, pins: [] } });
  });

  it('reads an owner.proof adapter, life and pins of each algorithm (T4758)', () => {
    const pins = [
      { keyId: 'hello-1', algorithm: 'rsa-pkcs1-sha256', publicKeyPem: publicPem('rsa') },
      { keyId: 'enclave:2', algorithm: 'ecdsa-p256-sha256', publicKeyPem: publicPem('ec') },
      { keyId: 'polkit.3', algorithm: 'ed25519', publicKeyPem: publicPem('ed25519') },
    ];
    const { config, issues } = parseConfig({ ...ROSTER, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 120, pins } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.owner.proof, { adapter: 'windows-hello', ttlSeconds: 120, pins });
  });

  it('keeps the owner.proof defaults for a bad adapter or life (T4758)', () => {
    for (const [proof, path] of [
      [{ adapter: 'face-id' }, 'owner.proof.adapter'],
      [{ ttlSeconds: 29 }, 'owner.proof.ttlSeconds'],
      [{ ttlSeconds: 601 }, 'owner.proof.ttlSeconds'],
      [{ ttlSeconds: 60.5 }, 'owner.proof.ttlSeconds'],
    ] as const) {
      const { config, issues } = parseConfig({ ...ROSTER, owner: { proof } });
      assert.deepEqual(paths(issues), [path], path);
      assert.deepEqual(config.owner, DEFAULT_OWNER, path);
    }
    assert.deepEqual(paths(parseConfig({ ...ROSTER, owner: 'on' }).issues), ['owner']);
  });

  it('drops an owner.proof pin that is incomplete, badly named, of an unknown algorithm or of the wrong key kind (T4758)', () => {
    const good = { keyId: 'k1', algorithm: 'ed25519', publicKeyPem: publicPem('ed25519') };
    const cases: readonly (readonly [unknown, readonly string[]])[] = [
      ['k1', ['owner.proof.pins[0]']],
      [{ algorithm: 'ed25519', publicKeyPem: good.publicKeyPem }, ['owner.proof.pins[0].keyId']],
      [{ ...good, keyId: 'two words' }, ['owner.proof.pins[0].keyId']],
      [{ ...good, keyId: 'k'.repeat(129) }, ['owner.proof.pins[0].keyId']],
      [{ ...good, algorithm: 'ecdsa-p384-sha384' }, ['owner.proof.pins[0].algorithm']],
      [{ keyId: 'k1', algorithm: 'ed25519' }, ['owner.proof.pins[0].publicKeyPem']],
      [{ ...good, publicKeyPem: 'not a key' }, ['owner.proof.pins[0].publicKeyPem']],
      [{ ...good, algorithm: 'rsa-pkcs1-sha256' }, ['owner.proof.pins[0].publicKeyPem']],
      [{ ...good, algorithm: 'ecdsa-p256-sha256', publicKeyPem: publicPem('p384') }, ['owner.proof.pins[0].publicKeyPem']],
      [{ ...good, algorithm: 'rsa-pkcs1-sha256', publicKeyPem: publicPem('rsa1024') }, ['owner.proof.pins[0].publicKeyPem']],
    ];
    for (const [pin, expected] of cases) {
      const { config, issues } = parseConfig({ ...ROSTER, owner: { proof: { adapter: 'polkit', pins: [pin, { ...good, keyId: 'k2' }] } } });
      assert.deepEqual(paths(issues), expected, JSON.stringify(pin));
      assert.deepEqual(config.owner.proof.pins.map((kept) => kept.keyId), ['k2'], JSON.stringify(pin));
    }
  });

  it('names the size of an owner.proof RSA pin under 2048 bits (T5792)', () => {
    const pin = { keyId: 'hello-1', algorithm: 'rsa-pkcs1-sha256', publicKeyPem: publicPem('rsa1024') };
    const { issues } = parseConfig({ ...ROSTER, owner: { proof: { pins: [pin] } } });
    assert.deepEqual(paths(issues), ['owner.proof.pins[0].publicKeyPem']);
    assert.match(issues[0]?.message ?? '', /expected an RSA key of at least 2048 bits \(got 1024\)/);
  });

  it('refuses an owner.proof key id pinned twice and a pin list past its cap (T4758)', () => {
    const pin = { keyId: 'k1', algorithm: 'ed25519', publicKeyPem: publicPem('ed25519') };
    assert.deepEqual(paths(parseConfig({ ...ROSTER, owner: { proof: { pins: [pin, pin] } } }).issues), ['owner.proof.pins']);
    const many = Array.from({ length: 9 }, (_, index) => ({ ...pin, keyId: `k${index}` }));
    const { config, issues } = parseConfig({ ...ROSTER, owner: { proof: { pins: many } } });
    assert.deepEqual(paths(issues), ['owner.proof.pins']);
    assert.deepEqual(config.owner.proof.pins, []);
  });

  it('reads ui.mode as terminal, window or both, terminal by default, and keeps the default for any other value (T5105)', () => {
    for (const mode of ['terminal', 'window', 'both'] as const) {
      const { config, issues } = parseConfig({ ...ROSTER, ui: { mode } });
      assert.deepEqual(config.ui, { mode });
      assert.deepEqual(issues, []);
    }
    for (const mode of ['Window', 'tab', '', 7, true]) {
      const { config, issues } = parseConfig({ ...ROSTER, ui: { mode } });
      assert.deepEqual(paths(issues), ['ui.mode'], String(mode));
      assert.deepEqual(config.ui, { mode: 'terminal' }, String(mode));
    }
    assert.match(parseConfig({ ...ROSTER, ui: { mode: 'tab' } }).issues[0]?.message ?? '', /expected one of terminal, window, both/);
  });

  it('reads needsYou, leaves out an unknown kind, and refuses a list that is no list or names more kinds than there are', () => {
    const own = { enabled: false, kinds: ['error'], osToast: true };
    assert.deepEqual(parseConfig({ ...ROSTER, needsYou: own }).config.needsYou, own);
    const unknown = parseConfig({ ...ROSTER, needsYou: { kinds: ['question', 'nag', 7] } });
    assert.deepEqual(paths(unknown.issues), ['needsYou.kinds[1]', 'needsYou.kinds[2]']);
    assert.match(unknown.issues[0]?.message ?? '', /expected one of permission, question, elicitation, decision, error/);
    assert.deepEqual(unknown.config.needsYou.kinds, ['question']);
    const notList = parseConfig({ ...ROSTER, needsYou: { kinds: 'question', osToast: 'yes' } });
    assert.deepEqual(paths(notList.issues), ['needsYou.kinds', 'needsYou.osToast']);
    assert.deepEqual(notList.config.needsYou, { enabled: true, kinds: ['permission', 'question', 'elicitation', 'decision'], osToast: false });
    assert.deepEqual(paths(parseConfig({ ...ROSTER, needsYou: { kinds: ['error', 'error', 'error', 'error', 'error', 'error'] } }).issues), ['needsYou.kinds']);
  });

  it('reads meetingNotices, and refuses a lead time under 0 or past two hours', () => {
    const set = { enabled: false, beforeMinutes: 0, atStart: false, missedAfterMinutes: 120, osToast: false, tabToast: false, leadInbox: false };
    assert.deepEqual(parseConfig({ ...ROSTER, meetingNotices: set }).config.meetingNotices, set);
    const { config, issues } = parseConfig({ ...ROSTER, meetingNotices: { beforeMinutes: -1, missedAfterMinutes: 121 } });
    assert.deepEqual(paths(issues), ['meetingNotices.beforeMinutes', 'meetingNotices.missedAfterMinutes']);
    assert.equal(config.meetingNotices.beforeMinutes, 5);
    assert.equal(config.meetingNotices.missedAfterMinutes, 5);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, meetingNotices: { osToast: 'yes' } }).issues), ['meetingNotices.osToast']);
  });

  it('reads loops.chainNudgeAt, where 0 turns the nudge off, and refuses a value past 50', () => {
    assert.equal(parseConfig({ ...ROSTER, loops: { chainNudgeAt: 0 } }).config.loops.chainNudgeAt, 0);
    const { config, issues } = parseConfig({ ...ROSTER, loops: { chainNudgeAt: 51 } });
    assert.deepEqual(paths(issues), ['loops.chainNudgeAt']);
    assert.equal(config.loops.chainNudgeAt, 3);
  });

  it('reads guards.answerSeconds, 5 to 90, and keeps the whole limit for any other value (T7817)', () => {
    assert.equal(parseConfig({ ...ROSTER, guards: { answerSeconds: 5 } }).config.guards.answerSeconds, 5);
    for (const answerSeconds of [4, 91, 12.5, '30']) {
      const { config, issues } = parseConfig({ ...ROSTER, guards: { answerSeconds } });
      assert.deepEqual(paths(issues), ['guards.answerSeconds'], String(answerSeconds));
      assert.equal(config.guards.answerSeconds, 90, String(answerSeconds));
    }
  });

  it('reads wake, on for p1 by default, and refuses a priority under 1 or waits past their bounds', () => {
    assert.deepEqual(parseConfig(ROSTER).config.wake, { enabled: true, priority: 1, batchSeconds: 120, minGapMinutes: 15, maxGapMinutes: 30, pileUpTasks: 3, pileUpHours: 2 });
    const own = { enabled: false, priority: 2, batchSeconds: 0, minGapMinutes: 0, maxGapMinutes: 0, pileUpTasks: 0, pileUpHours: 0 };
    assert.deepEqual(parseConfig({ ...ROSTER, wake: own }).config.wake, own);
    const { config, issues } = parseConfig({ ...ROSTER, wake: { priority: 0, batchSeconds: 3601, minGapMinutes: 1441, maxGapMinutes: 1441, pileUpTasks: 51, pileUpHours: 169 } });
    assert.deepEqual(paths(issues), ['wake.priority', 'wake.batchSeconds', 'wake.minGapMinutes', 'wake.maxGapMinutes', 'wake.pileUpTasks', 'wake.pileUpHours']);
    assert.deepEqual(config.wake, DEFAULT_WAKE);
  });

  it('reads wake.pileUpTasks and wake.pileUpHours, 3 tasks and 2 hours by default, 0 turning either off (T6895)', () => {
    assert.deepEqual(parseConfig({ ...ROSTER, wake: { pileUpTasks: 5, pileUpHours: 0 } }).config.wake, { ...DEFAULT_WAKE, pileUpTasks: 5, pileUpHours: 0 });
    const { config, issues } = parseConfig({ ...ROSTER, wake: { pileUpTasks: -1, pileUpHours: 'soon' } });
    assert.deepEqual(paths(issues), ['wake.pileUpTasks', 'wake.pileUpHours']);
    assert.equal(config.wake.pileUpTasks, 3);
    assert.equal(config.wake.pileUpHours, 2);
  });

  it('reads wake.maxGapMinutes, at least the least gap, and reads one below it as the least (T4852)', () => {
    assert.equal(parseConfig({ ...ROSTER, wake: { minGapMinutes: 10, maxGapMinutes: 45 } }).config.wake.maxGapMinutes, 45);
    assert.equal(parseConfig({ ...ROSTER, wake: { minGapMinutes: 40 } }).config.wake.maxGapMinutes, 40, 'a least gap past the default most keeps one gap');
    const { config, issues } = parseConfig({ ...ROSTER, wake: { minGapMinutes: 20, maxGapMinutes: 10 } });
    assert.deepEqual(paths(issues), ['wake.maxGapMinutes']);
    assert.match(issues[0]?.message ?? '', /less than wake\.minGapMinutes \(20\); read as 20/);
    assert.equal(config.wake.maxGapMinutes, 20);
  });

  it('reads meeting.panel.enabled, on by default, and refuses a value that is not a boolean (T2512)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.meeting, DEFAULT_MEETING);
    assert.equal(parseConfig({ ...ROSTER, meeting: { panel: { enabled: false } } }).config.meeting.panel.enabled, false);
    const bad = parseConfig({ ...ROSTER, meeting: { panel: { enabled: 'no' } } });
    assert.deepEqual([paths(bad.issues), bad.config.meeting], [['meeting.panel.enabled'], DEFAULT_MEETING]);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, meeting: { panel: true } }).issues), ['meeting.panel']);
  });

  it('reads autoUpdate.suggestedChannel, unset by default, and refuses a name that is no release channel (T6180)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.autoUpdate, {});
    assert.deepEqual(parseConfig({ ...ROSTER, autoUpdate: { suggestedChannel: 'preview' } }).config.autoUpdate, { suggestedChannel: 'preview' });
    const bad = parseConfig({ ...ROSTER, autoUpdate: { suggestedChannel: 'nightly' } });
    assert.deepEqual([paths(bad.issues), bad.config.autoUpdate], [['autoUpdate.suggestedChannel'], {}]);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, autoUpdate: { suggestedChannel: 1 } }).issues), ['autoUpdate.suggestedChannel']);
  });

  it('reads cliOnPath.enabled, on by default, and refuses a value that is not a boolean (T5095)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.cliOnPath, { enabled: true });
    assert.deepEqual(parseConfig({ ...ROSTER, cliOnPath: { enabled: false } }).config.cliOnPath, { enabled: false });
    const bad = parseConfig({ ...ROSTER, cliOnPath: { enabled: 'no' } });
    assert.deepEqual([paths(bad.issues), bad.config.cliOnPath], [['cliOnPath.enabled'], { enabled: true }]);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, cliOnPath: false }).issues), ['cliOnPath']);
  });

  it('reads meeting.spotlight, on at 0.6 by default, and refuses a dim outside 0.1 to 0.9 or a non-boolean enabled (T2517, T2523)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.meeting.spotlight, { enabled: true, dim: 0.6, breakthroughSeconds: 120 });
    assert.deepEqual(parseConfig({ ...ROSTER, meeting: { spotlight: { enabled: false, dim: 0.3 } } }).config.meeting.spotlight, {
      enabled: false,
      dim: 0.3,
      breakthroughSeconds: 120,
    });
    for (const dim of [0.05, 0.95, 'dark']) {
      const bad = parseConfig({ ...ROSTER, meeting: { spotlight: { dim } } });
      assert.deepEqual([paths(bad.issues), bad.config.meeting.spotlight.dim], [['meeting.spotlight.dim'], 0.6], String(dim));
    }
    const notBoolean = parseConfig({ ...ROSTER, meeting: { spotlight: { enabled: 'yes' } } });
    assert.deepEqual([paths(notBoolean.issues), notBoolean.config.meeting.spotlight.enabled], [['meeting.spotlight.enabled'], true]);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, meeting: { spotlight: 1 } }).issues), ['meeting.spotlight']);
  });

  it('reads meeting.ownerLeftMinutes, 15 by default, 0 turning the check off, and refuses one outside 0 to 240 or not whole (#921)', () => {
    assert.equal(parseConfig(ROSTER).config.meeting.ownerLeftMinutes, 15);
    for (const minutes of [0, 30, 240]) {
      const good = parseConfig({ ...ROSTER, meeting: { ownerLeftMinutes: minutes } });
      assert.deepEqual([paths(good.issues), good.config.meeting.ownerLeftMinutes], [[], minutes]);
    }
    for (const minutes of [-1, 241, 2.5, '15']) {
      const bad = parseConfig({ ...ROSTER, meeting: { ownerLeftMinutes: minutes } });
      assert.deepEqual([paths(bad.issues), bad.config.meeting.ownerLeftMinutes], [['meeting.ownerLeftMinutes'], 15], String(minutes));
    }
  });

  it('reads meeting.spotlight.breakthroughSeconds, 120 by default, and refuses one outside 10 to 3600 or not whole (T2524)', () => {
    const set = parseConfig({ ...ROSTER, meeting: { spotlight: { breakthroughSeconds: 30 } } });
    assert.deepEqual([set.issues, set.config.meeting.spotlight.breakthroughSeconds], [[], 30]);
    for (const breakthroughSeconds of [9, 3601, 12.5, 'soon']) {
      const bad = parseConfig({ ...ROSTER, meeting: { spotlight: { breakthroughSeconds } } });
      assert.deepEqual(
        [paths(bad.issues), bad.config.meeting.spotlight.breakthroughSeconds],
        [['meeting.spotlight.breakthroughSeconds'], 120],
        String(breakthroughSeconds),
      );
    }
  });

  it('reads meeting.statusLine, on in magenta with "owner in meeting" by default, and refuses a bad colour or held text (T2513, #1675)', () => {
    const defaults = { enabled: true, colour: '#8b57e3', heldText: 'owner in meeting' };
    assert.deepEqual(parseConfig(ROSTER).config.meeting.statusLine, defaults);
    const set = { enabled: false, colour: '#FF8800', heldText: 'held for the meeting' };
    assert.deepEqual(parseConfig({ ...ROSTER, meeting: { statusLine: set } }).config.meeting.statusLine, set);
    for (const colour of ['red', '#fff', '#12345g', 'd75fd7', 7]) {
      const bad = parseConfig({ ...ROSTER, meeting: { statusLine: { colour } } });
      assert.deepEqual([paths(bad.issues), bad.config.meeting.statusLine.colour], [['meeting.statusLine.colour'], defaults.colour], String(colour));
    }
    for (const heldText of ['x'.repeat(41), 'two\nlines', '', 3]) {
      const bad = parseConfig({ ...ROSTER, meeting: { statusLine: { heldText } } });
      assert.deepEqual([paths(bad.issues), bad.config.meeting.statusLine.heldText], [['meeting.statusLine.heldText'], defaults.heldText], String(heldText));
    }
    const notBoolean = parseConfig({ ...ROSTER, meeting: { statusLine: { enabled: 'no' } } });
    assert.deepEqual([paths(notBoolean.issues), notBoolean.config.meeting.statusLine.enabled], [['meeting.statusLine.enabled'], true]);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, meeting: { statusLine: 'on' } }).issues), ['meeting.statusLine']);
  });

  it('reads timeZone, leaves it unset by default, and refuses a name the system does not know', () => {
    assert.equal(parseConfig({ ...ROSTER, timeZone: 'Asia/Jerusalem' }).config.timeZone, 'Asia/Jerusalem');
    assert.equal('timeZone' in parseConfig(ROSTER).config, false);
    const unknown = parseConfig({ ...ROSTER, timeZone: 'IDT' });
    assert.deepEqual([paths(unknown.issues), 'timeZone' in unknown.config], [['timeZone'], false]);
  });

  it('reads wake.dayStartUtc, and refuses a malformed one or one in the quiet hours', () => {
    const quietHours = { startUtc: '22:00', endUtc: '06:00', action: 'ask' };
    const budget = { enabled: true, quietHours };
    assert.equal(parseConfig({ ...ROSTER, budget, wake: { dayStartUtc: '06:00' } }).config.wake.dayStartUtc, '06:00');
    assert.equal(parseConfig({ ...ROSTER, wake: { dayStartUtc: '03:00' } }).config.wake.dayStartUtc, '03:00', 'no quiet hours, no clash');
    const malformed = parseConfig({ ...ROSTER, wake: { dayStartUtc: '6:00' } });
    assert.deepEqual(paths(malformed.issues), ['wake.dayStartUtc']);
    assert.equal(malformed.config.wake.dayStartUtc, undefined);
    const quiet = parseConfig({ ...ROSTER, budget, wake: { dayStartUtc: '05:59' } });
    assert.deepEqual(quiet.issues, [{ path: 'wake.dayStartUtc', message: "is in the budget's quiet hours (22:00 to 06:00 UTC), where no session wakes" }]);
    assert.deepEqual(quiet.config.wake, DEFAULT_WAKE);
  });

  it('reads tests.maxFailureChars, and refuses a value under 500 or past 50,000', () => {
    assert.equal(parseConfig({ ...ROSTER, tests: { maxFailureChars: 500 } }).config.tests.maxFailureChars, 500);
    assert.equal(parseConfig({ ...ROSTER, tests: { maxFailureChars: 50_000 } }).config.tests.maxFailureChars, 50_000);
    for (const wrong of [499, 50_001]) {
      const { config, issues } = parseConfig({ ...ROSTER, tests: { maxFailureChars: wrong } });
      assert.deepEqual(paths(issues), ['tests.maxFailureChars']);
      assert.equal(config.tests.maxFailureChars, 4000);
    }
  });

  it('reads steps.backupDays, and refuses a value under 1, past 365 or not a whole number', () => {
    assert.equal(parseConfig({ ...ROSTER, steps: { backupDays: 1 } }).config.steps.backupDays, 1);
    assert.equal(parseConfig({ ...ROSTER, steps: { backupDays: 365 } }).config.steps.backupDays, 365);
    for (const wrong of [0, 366, 2.5, '7']) {
      const { config, issues } = parseConfig({ ...ROSTER, steps: { backupDays: wrong } });
      assert.deepEqual(paths(issues), ['steps.backupDays']);
      assert.equal(config.steps.backupDays, 7);
    }
  });

  it('reads stackCheck.everyDays, 0 for never, and refuses a value under 0, past 366 or not a whole number', () => {
    for (const good of [0, 1, 366]) {
      assert.equal(parseConfig({ ...ROSTER, stackCheck: { everyDays: good } }).config.stackCheck.everyDays, good);
    }
    for (const wrong of [-1, 367, 30.5, '30']) {
      const { config, issues } = parseConfig({ ...ROSTER, stackCheck: { everyDays: wrong } });
      assert.deepEqual(paths(issues), ['stackCheck.everyDays']);
      assert.equal(config.stackCheck.everyDays, 30);
    }
  });

  it('reads tests.idleStopSeconds, 0 for never, and refuses a value under 0 or past a day (#1532)', () => {
    assert.equal(parseConfig({ ...ROSTER, tests: { idleStopSeconds: 0 } }).config.tests.idleStopSeconds, 0);
    assert.equal(parseConfig({ ...ROSTER, tests: { idleStopSeconds: 86_400 } }).config.tests.idleStopSeconds, 86_400);
    for (const wrong of [-1, 86_401]) {
      const { config, issues } = parseConfig({ ...ROSTER, tests: { idleStopSeconds: wrong } });
      assert.deepEqual(paths(issues), ['tests.idleStopSeconds']);
      assert.equal(config.tests.idleStopSeconds, 600);
    }
  });

  it('reads github.activity as a boolean and github.followMax within 0 to 100, reporting a wrong one and keeping its default', () => {
    const set = parseConfig({ ...ROSTER, github: { activity: false, followMax: 0 } });
    assert.deepEqual(set.issues, []);
    assert.equal(set.config.github.activity, false);
    assert.equal(set.config.github.followMax, 0);
    assert.equal(parseConfig({ ...ROSTER, github: { followMax: 100 } }).config.github.followMax, 100);
    const wrongSwitch = parseConfig({ ...ROSTER, github: { activity: 'yes' } });
    assert.deepEqual(paths(wrongSwitch.issues), ['github.activity']);
    assert.equal(wrongSwitch.config.github.activity, true);
    for (const wrong of [-1, 101, 2.5, '5']) {
      const parsed = parseConfig({ ...ROSTER, github: { followMax: wrong } });
      assert.deepEqual(paths(parsed.issues), ['github.followMax']);
      assert.equal(parsed.config.github.followMax, 20);
    }
  });

  it('reads sync: the scope switch, its assigned word, its labels kept once whatever their case, and the caps within bounds (T5013)', () => {
    const set = parseConfig({ ...ROSTER, sync: { scope: { all: true, assigned: 'none', labels: ['Ops', 'ops', 'triage'] }, maxOpen: 0, maxNewPerSync: 1000 } });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.sync, { scope: { all: true, assigned: 'none', labels: ['Ops', 'triage'] }, maxOpen: 0, maxNewPerSync: 1000 });
    assert.deepEqual(parseConfig({ ...ROSTER, sync: { scope: { labels: [] } } }).config.sync.scope.labels, []);
  });

  it('reports each wrong sync value and keeps its default (T5013)', () => {
    const cases: readonly (readonly [Record<string, unknown>, string])[] = [
      [{ scope: { all: 'yes' } }, 'sync.scope.all'],
      [{ scope: { assigned: 'everyone' } }, 'sync.scope.assigned'],
      [{ scope: { labels: 'teamrig' } }, 'sync.scope.labels'],
      [{ scope: { labels: Array.from({ length: 21 }, (_, index) => 'l' + String(index)) } }, 'sync.scope.labels'],
      [{ scope: 'all' }, 'sync.scope'],
      [{ maxOpen: -1 }, 'sync.maxOpen'],
      [{ maxOpen: 5001 }, 'sync.maxOpen'],
      [{ maxNewPerSync: 2.5 }, 'sync.maxNewPerSync'],
      [{ maxNewPerSync: 1001 }, 'sync.maxNewPerSync'],
    ];
    for (const [sync, path] of cases) {
      const { config, issues } = parseConfig({ ...ROSTER, sync });
      assert.deepEqual(paths(issues), [path], path);
      assert.deepEqual(config.sync, DEFAULT_SYNC, path);
    }
  });

  it('reports a wrong sync label and drops it alone, keeping the good ones (T5013)', () => {
    for (const wrong of ['a\nb', 'x'.repeat(256)]) {
      const { config, issues } = parseConfig({ ...ROSTER, sync: { scope: { labels: [wrong, 'ops'] } } });
      assert.deepEqual(paths(issues), ['sync.scope.labels[0]']);
      assert.deepEqual(config.sync.scope.labels, ['ops']);
    }
  });

  it("reads github.fields: the push switch, a field name or an empty one that writes none, each priority level's options over the default's, and each kind's type list (T3406)", () => {
    assert.deepEqual(parseConfig(ROSTER).config.github.fields, {
      push: true,
      priority: 'Priority',
      priorityOptions: { p0: ['P0', 'Urgent'], p1: ['P1', 'Urgent'], p2: ['P2', 'High'], p3: ['P3', 'Medium'], p4: ['P4', 'Low'], p5: ['P5', 'Low'] },
      startDate: 'Start date',
      targetDate: 'Target date',
      score: 'Score',
      types: { task: ['Task'], bug: ['Bug'], goal: ['Feature', 'Goal'], design: ['Design'] },
    });
    const { config, issues } = parseConfig({ ...ROSTER, github: { fields: { push: false, score: '', priority: 'Urgency', priorityOptions: { p2: ['Normal'], p6: ['Lowest'] }, types: { goal: ['Epic'], design: [] } } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.github.fields, {
      push: false,
      priority: 'Urgency',
      priorityOptions: { ...DEFAULT_ISSUE_FIELDS.priorityOptions, p2: ['Normal'], p6: ['Lowest'] },
      startDate: 'Start date',
      targetDate: 'Target date',
      score: '',
      types: { task: ['Task'], bug: ['Bug'], goal: ['Epic'], design: [] },
    });
    const wrongs: ReadonlyArray<readonly [unknown, string]> = [
      [{ push: 'yes' }, 'github.fields.push'],
      [{ priority: 'a\u0007b' }, 'github.fields.priority'],
      [{ startDate: 'x'.repeat(101) }, 'github.fields.startDate'],
      [{ targetDate: 3 }, 'github.fields.targetDate'],
      [{ types: { bug: ['A', 'B', 'C', 'D', 'E', 'F'] } }, 'github.fields.types.bug'],
      [{ types: { task: ['Task', 'line\nbreak'] } }, 'github.fields.types.task[1]'],
      [{ types: 'Task' }, 'github.fields.types'],
      [{ priorityOptions: { high: ['High'] } }, 'github.fields.priorityOptions.high'],
      [{ priorityOptions: { p1: 'Urgent' } }, 'github.fields.priorityOptions.p1'],
    ];
    for (const [fields, path] of wrongs) {
      const parsed = parseConfig({ ...ROSTER, github: { fields } });
      assert.deepEqual(paths(parsed.issues), [path], path);
      assert.deepEqual(parsed.config.github.fields, DEFAULT_ISSUE_FIELDS, path);
    }
  });

  it('reads github repos and owners in lowercase, closedDays within 1 to 365 and probeSeconds 0 or within 30 to 3600', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      github: { repos: ['Acme/Web', 'acme/docs.site'], owners: { OctoCat: 'bravo' }, closedDays: 365, probeSeconds: 0 },
    });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.github, {
      repos: ['acme/web', 'acme/docs.site'],
      owners: { octocat: 'bravo' },
      areaOwners: {},
      areaPaths: {},
      sessions: {},
      closedDays: 365,
      probeSeconds: 0,
      statusPush: false,
      fields: DEFAULT_ISSUE_FIELDS,
      acceptLabel: 'teamrig',
      designAssignees: [],
      similarThreshold: 0.35,
      activity: true,
      followMax: 20,
      stamp: true,
    });
    assert.equal(parseConfig({ ...ROSTER, github: { statusPush: true } }).config.github.statusPush, true);
    assert.equal(parseConfig({ ...ROSTER, github: { stamp: false } }).config.github.stamp, false);
    for (const wrong of ['no', 0]) {
      const parsed = parseConfig({ ...ROSTER, github: { stamp: wrong } });
      assert.deepEqual(paths(parsed.issues), ['github.stamp']);
      assert.equal(parsed.config.github.stamp, true);
    }
    for (const wrong of ['yes', 1]) {
      const parsed = parseConfig({ ...ROSTER, github: { statusPush: wrong } });
      assert.deepEqual(paths(parsed.issues), ['github.statusPush']);
      assert.equal(parsed.config.github.statusPush, false);
    }
    for (const wrong of [0, 366]) {
      const parsed = parseConfig({ ...ROSTER, github: { closedDays: wrong } });
      assert.deepEqual(paths(parsed.issues), ['github.closedDays']);
      assert.equal(parsed.config.github.closedDays, 14);
    }
    for (const good of [30, 3600]) {
      assert.equal(parseConfig({ ...ROSTER, github: { probeSeconds: good } }).config.github.probeSeconds, good);
    }
    for (const wrong of [-1, 1, 29, 3601, 2.5]) {
      const parsed = parseConfig({ ...ROSTER, github: { probeSeconds: wrong } });
      assert.deepEqual(paths(parsed.issues), ['github.probeSeconds']);
      assert.equal(parsed.config.github.probeSeconds, 60);
    }
    assert.deepEqual(parseConfig({ ...ROSTER, github: { probeSeconds: 29 } }).issues[0]?.message, 'expected 0 (no watch) or at least 30, got 29');
    const dropped = parseConfig({ ...ROSTER, github: { everyMinutes: 15 } });
    assert.deepEqual(paths(dropped.issues), ['github.everyMinutes']);
    assert.match(dropped.issues[0]?.message ?? '', /^is no longer read: issue watch syncs when GitHub changed/);
  });

  it('reads github issueAtAdd as one of the repos in lowercase, and reports any other repository as unset', () => {
    const repos = ['acme/web', 'acme/docs'];
    const { config, issues } = parseConfig({ ...ROSTER, github: { repos, issueAtAdd: 'Acme/Web' } });
    assert.deepEqual(issues, []);
    assert.equal(config.github.issueAtAdd, 'acme/web');
    const outside = parseConfig({ ...ROSTER, github: { repos, issueAtAdd: 'acme/other' } });
    assert.deepEqual(paths(outside.issues), ['github.issueAtAdd']);
    assert.match(outside.issues[0]?.message ?? '', /is not one of github\.repos/);
    assert.equal(outside.config.github.issueAtAdd, undefined);
    for (const wrong of [7, '', ' ']) {
      const parsed = parseConfig({ ...ROSTER, github: { repos, issueAtAdd: wrong } });
      assert.deepEqual(paths(parsed.issues), ['github.issueAtAdd']);
      assert.equal(parsed.config.github.issueAtAdd, undefined);
    }
  });

  it('reads a github block written back whole as it was, with issueAtAdd left out while unset', () => {
    const first = parseConfig({ ...ROSTER, github: { repos: ['acme/web'] } });
    assert.equal('issueAtAdd' in first.config.github, false);
    const again = parseConfig({ ...ROSTER, github: JSON.parse(JSON.stringify(first.config.github)) });
    assert.deepEqual(again.issues, []);
    assert.deepEqual(again.config.github, first.config.github);
  });

  it('reads the register similar threshold within 0 to 1, else keeps 0.35', () => {
    assert.equal(parseConfig(ROSTER).config.register.similarThreshold, 0.35);
    for (const good of [0, 0.6, 1]) {
      const { config, issues } = parseConfig({ ...ROSTER, register: { similarThreshold: good } });
      assert.deepEqual(issues, []);
      assert.equal(config.register.similarThreshold, good);
    }
    for (const wrong of [-0.1, 1.01, '0.5']) {
      const parsed = parseConfig({ ...ROSTER, register: { similarThreshold: wrong } });
      assert.deepEqual(paths(parsed.issues), ['register.similarThreshold'], JSON.stringify(wrong));
      assert.equal(parsed.config.register.similarThreshold, 0.35);
    }
  });

  it('reads the github similar threshold within 0 to 1, else keeps 0.35', () => {
    for (const good of [0, 0.5, 1]) {
      const { config, issues } = parseConfig({ ...ROSTER, github: { similarThreshold: good } });
      assert.deepEqual(issues, []);
      assert.equal(config.github.similarThreshold, good);
    }
    for (const wrong of [-0.1, 1.01, '0.5']) {
      const parsed = parseConfig({ ...ROSTER, github: { similarThreshold: wrong } });
      assert.deepEqual(paths(parsed.issues), ['github.similarThreshold'], JSON.stringify(wrong));
      assert.equal(parsed.config.github.similarThreshold, 0.35);
    }
  });

  it('reads the github watcher as one of the sessions, else leaves it unset for the lead', () => {
    const { config, issues } = parseConfig({ ...ROSTER, github: { watcher: 'bravo' } });
    assert.deepEqual(issues, []);
    assert.equal(config.github.watcher, 'bravo');
    assert.ok(!('watcher' in parseConfig(ROSTER).config.github));
    for (const wrong of ['zulu', 'Not A Name', 7]) {
      const parsed = parseConfig({ ...ROSTER, github: { watcher: wrong } });
      assert.deepEqual(paths(parsed.issues), ['github.watcher'], JSON.stringify(wrong));
      assert.ok(!('watcher' in parsed.config.github), JSON.stringify(wrong));
    }
  });

  it("reads the push guard's sensitive paths as a team's own globs, else keeps the owner's default list (T3448)", () => {
    const defaults = parseConfig(ROSTER).config.pushGuard.sensitivePaths;
    assert.deepEqual(defaults, DEFAULT_SENSITIVE_PATHS);
    assert.ok(defaults.includes('tools/**') && defaults.includes('*guard*') && defaults.includes('package.json'), JSON.stringify(defaults));
    const { config, issues } = parseConfig({ ...ROSTER, pushGuard: { sensitivePaths: ['src/billing/**', '*.sql'] } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.pushGuard.sensitivePaths, ['src/billing/**', '*.sql']);
    assert.deepEqual(parseConfig({ ...ROSTER, pushGuard: { sensitivePaths: [] } }).config.pushGuard.sensitivePaths, []);
    for (const wrong of ['tools/**', [''], ['x'.repeat(201)], ['a\nb'], [7], Array.from({ length: 129 }, (_, i) => `p${i}`)]) {
      const parsed = parseConfig({ ...ROSTER, pushGuard: { sensitivePaths: wrong } });
      assert.ok(parsed.issues.length > 0 && paths(parsed.issues).every((path) => path.startsWith('pushGuard.sensitivePaths')), JSON.stringify(parsed.issues));
    }
  });

  it("reads the push guard's low-risk paths as a team's own globs, else keeps docs text and pictures only (T3448)", () => {
    const defaults = parseConfig(ROSTER).config.pushGuard.lowRiskPaths;
    assert.deepEqual(defaults, DEFAULT_LOW_RISK_PATHS);
    assert.ok(defaults.length > 0 && defaults.every((glob) => glob.startsWith('docs/**/*.')), JSON.stringify(defaults));
    const { config, issues } = parseConfig({ ...ROSTER, pushGuard: { lowRiskPaths: ['src/pane/**', 'README.md'] } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.pushGuard.lowRiskPaths, ['src/pane/**', 'README.md']);
    assert.deepEqual(parseConfig({ ...ROSTER, pushGuard: { lowRiskPaths: [] } }).config.pushGuard.lowRiskPaths, [], 'none: every outside change is sensitive');
    for (const wrong of ['docs/**', [''], ['x'.repeat(201)], ['a\nb'], [7], Array.from({ length: 129 }, (_, i) => `p${i}`)]) {
      const parsed = parseConfig({ ...ROSTER, pushGuard: { lowRiskPaths: wrong } });
      assert.ok(parsed.issues.length > 0 && paths(parsed.issues).every((path) => path.startsWith('pushGuard.lowRiskPaths')), JSON.stringify(parsed.issues));
    }
  });

  it('reads the github accept label as one line of at most 50 characters, else keeps teamrig', () => {
    const { config, issues } = parseConfig({ ...ROSTER, github: { acceptLabel: 'Accepted by triage' } });
    assert.deepEqual(issues, []);
    assert.equal(config.github.acceptLabel, 'Accepted by triage');
    assert.equal(parseConfig({ ...ROSTER, github: { acceptLabel: 'x'.repeat(50) } }).config.github.acceptLabel, 'x'.repeat(50));
    for (const wrong of ['', '  ', 'x'.repeat(51), 'a\nb', 7]) {
      const parsed = parseConfig({ ...ROSTER, github: { acceptLabel: wrong } });
      assert.deepEqual(paths(parsed.issues), ['github.acceptLabel'], JSON.stringify(wrong));
      assert.equal(parsed.config.github.acceptLabel, 'teamrig');
    }
  });

  it('reads the github design assignees as GitHub logins in lowercase, each once, else keeps none (T5461)', () => {
    const { config, issues } = parseConfig({ ...ROSTER, github: { designAssignees: ['OwnerLogin', 'x'.repeat(39)] } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.github.designAssignees, ['ownerlogin', 'x'.repeat(39)]);
    const twice = parseConfig({ ...ROSTER, github: { designAssignees: ['ownerlogin', 'OwnerLogin'] } });
    assert.deepEqual(paths(twice.issues), ['github.designAssignees']);
    assert.deepEqual(twice.config.github.designAssignees, ['ownerlogin']);
    for (const wrong of [[''], ['owner login'], ['x'.repeat(40)], ['-owner'], [7], 'ownerlogin', Array.from({ length: 11 }, (_, at) => `owner${at}`)]) {
      const parsed = parseConfig({ ...ROSTER, github: { designAssignees: wrong } });
      assert.ok(paths(parsed.issues).every((path) => path.startsWith('github.designAssignees')) && parsed.issues.length > 0, JSON.stringify(wrong));
      assert.ok(parsed.config.github.designAssignees.every((login) => /^[a-z0-9][a-z0-9-]{0,38}$/u.test(login)), JSON.stringify(wrong));
    }
  });

  it('reads no service roles by default', () => {
    assert.deepEqual(parseConfig(ROSTER).config.serviceRoles, {});
  });

  it('reads a service role whose commands come from the table and whose holders are sessions of the team (T2984)', () => {
    const { config, issues } = parseConfig({ ...ROSTER, serviceRoles: { github: { holders: ['bravo'], commands: ['issue close'] } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.serviceRoles, { github: { holders: ['bravo'], commands: ['issue close'] } });
  });

  it('fails the load on an unknown command, a holder off the roster or a misspelt key, and leaves the role out (T2984 C3)', () => {
    const cases: readonly [unknown, readonly string[]][] = [
      [{ holders: ['bravo'], commands: ['issue *'] }, ['serviceRoles.github.commands[0]']],
      [{ holders: ['bravo'], commands: [7] }, ['serviceRoles.github.commands[0]']],
      [{ holders: ['bravo'], commands: ['issue close', 'issue close'] }, ['serviceRoles.github.commands[1]']],
      [{ holders: ['bravo'], commands: [] }, ['serviceRoles.github.commands']],
      [{ holders: ['bravo'] }, ['serviceRoles.github.commands']],
      [{ holders: ['zulu'], commands: ['issue close'] }, ['serviceRoles.github.holders[0]']],
      [{ holders: ['acme/bravo'], commands: ['issue close'] }, ['serviceRoles.github.holders[0]']],
      [{ holders: ['bravo', 'bravo'], commands: ['issue close'] }, ['serviceRoles.github.holders[1]']],
      [{ holders: [], commands: ['issue close'] }, ['serviceRoles.github.holders']],
      [{ holders: 'bravo', commands: ['issue close'] }, ['serviceRoles.github.holders']],
      [{ holder: ['bravo'], holders: ['bravo'], commands: ['issue close'] }, ['serviceRoles.github.holder']],
      ['bravo', ['serviceRoles.github']],
    ];
    for (const [role, expected] of cases) {
      const parsed = parseConfig({ ...ROSTER, serviceRoles: { github: role } });
      assert.deepEqual(paths(parsed.issues), expected, JSON.stringify(role));
      assert.deepEqual(parsed.config.serviceRoles, {}, JSON.stringify(role));
    }
  });

  it('drops a command name only a newer teamrig knows with a warning, grants the rest and keeps the load valid (#1478)', () => {
    const { config, issues, warnings } = parseConfig({ ...ROSTER, serviceRoles: { github: { holders: ['bravo'], commands: ['issue close', 'issue delete'] } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(paths(warnings), ['serviceRoles.github.commands[1]']);
    assert.match(warnings[0]?.message ?? '', /"issue delete" is no command this teamrig knows: a newer teamrig wrote it or it is misspelt, so this tab does not grant it; reload, or fix the name/);
    assert.deepEqual(config.serviceRoles, { github: { holders: ['bravo'], commands: ['issue close'] } });
  });

  it('leaves out a role whose every command is unknown, with a warning and no issue, so it grants nothing (#1478)', () => {
    const { config, issues, warnings } = parseConfig({ ...ROSTER, serviceRoles: { ship: { holders: 'team', commands: ['queue land'] } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(paths(warnings), ['serviceRoles.ship.commands[0]']);
    assert.deepEqual(config.serviceRoles, {});
  });

  it('reads "team" holders for the queued runs of the ship tool, which hold each caller to its own work (T2984 C4)', () => {
    const { config, issues } = parseConfig({ ...ROSTER, serviceRoles: { ship: { holders: 'team', commands: ['queue ship', 'queue merge'] } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.serviceRoles, { ship: { holders: 'team', commands: ['queue ship', 'queue merge'] } });
    const mixed = parseConfig({ ...ROSTER, serviceRoles: { ship: { holders: 'team', commands: ['queue ship', 'issue close'] } } });
    assert.match(mixed.issues[0]?.message ?? '', /every session issue close,/);
  });

  it('refuses "team" holders for a command that acts as whoever runs it (T2984 C4)', () => {
    const parsed = parseConfig({ ...ROSTER, serviceRoles: { github: { holders: 'team', commands: ['issue close'] } } });
    assert.deepEqual(paths(parsed.issues), ['serviceRoles.github.holders']);
    assert.match(parsed.issues[0]?.message ?? '', /acts as whoever runs it/);
    assert.deepEqual(parsed.config.serviceRoles, {});
  });

  it('refuses a role name outside the pattern and more roles than the limit', () => {
    const role = { holders: ['bravo'], commands: ['issue close'] };
    assert.deepEqual(paths(parseConfig({ ...ROSTER, serviceRoles: { 'Git Hub': role } }).issues), ['serviceRoles.Git Hub']);
    const many = Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`r${index}`, role]));
    const parsed = parseConfig({ ...ROSTER, serviceRoles: many });
    assert.deepEqual(paths(parsed.issues), ['serviceRoles']);
    assert.deepEqual(parsed.config.serviceRoles, {});
    assert.equal(Object.keys(parseConfig({ ...ROSTER, serviceRoles: Object.fromEntries(Object.entries(many).slice(0, 16)) }).config.serviceRoles).length, 16);
  });

  it('reads no connector section by default', () => {
    assert.deepEqual(parseConfig(ROSTER).config.connectors, {});
  });

  it('keeps each connector section as written, reading no key inside it (T4766)', () => {
    const connectors = { tracker2: { site: 'acme', nested: { depth: [1, 'two'] } }, 'code-host': {} };
    const { config, issues } = parseConfig({ ...ROSTER, connectors });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.connectors, connectors);
  });

  it('fails the load on a connector id no adapter could declare or a section that is no object, and leaves it out (T4766)', () => {
    const parsed = parseConfig({ ...ROSTER, connectors: { 'Code Host': {}, 'tracker-': {}, listed: ['site'], named: 'acme', kept: { site: 'acme' } } });
    assert.deepEqual(paths(parsed.issues), ['connectors.Code Host', 'connectors.tracker-', 'connectors.listed', 'connectors.named']);
    assert.match(parsed.issues[0]?.message ?? '', /expected a connector id: lower-case words joined by -/);
    assert.deepEqual(parsed.config.connectors, { kept: { site: 'acme' } });
    assert.deepEqual(paths(parseConfig({ ...ROSTER, connectors: 'acme' }).issues), ['connectors']);
  });

  it('reads chat (#2473): each kind to its connector ids, the caps and the aliases, with the defaults left out', () => {
    assert.deepEqual(parseConfig(ROSTER).config.chat, DEFAULT_CHAT);
    const chat = { notices: { blocker: ['phone'], decision: ['phone', 'desk'] }, caps: { digestMinutes: 5 }, aliases: { shop: 'Shop' } };
    const { config, issues } = parseConfig({ ...ROSTER, chat });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.chat, { notices: chat.notices, caps: { ...DEFAULT_CHAT.caps, digestMinutes: 5 }, aliases: { shop: 'Shop' } });
  });

  it('fails the load on an unknown notice kind, a bad connector id, a cap past its bounds or a tree cap below a sender cap', () => {
    const parsed = parseConfig({
      ...ROSTER,
      chat: { notices: { gossip: ['phone'], page: ['Phone'] }, caps: { digestMinutes: 0, perSenderPerHour: 40, treePerHour: 20 }, aliases: { web: 'a name far longer than twenty-four' } },
    });
    assert.deepEqual(paths(parsed.issues), ['chat.notices.gossip', 'chat.notices.page[0]', 'chat.caps.digestMinutes', 'chat.caps.treePerHour', 'chat.aliases.web']);
    assert.match(parsed.issues[0]?.message ?? '', /the kinds are decision, ask, blocker, page, meeting, answer/);
    assert.deepEqual(parsed.config.chat.notices, { page: [] });
  });

  it("takes owner senders in a connector's section and leaves the section as written (#2473)", () => {
    const connectors = { phone: { token: 'kept', senders: [{ id: '42', role: 'owner' }, { id: 'me@desk', role: 'owner' }] } };
    const { config, issues } = parseConfig({ ...ROSTER, connectors });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.connectors, connectors);
  });

  it('refuses a contact sender at load, and any role but owner, a stray key, a bad id or an id named twice (C5)', () => {
    const senders = [{ id: '1', role: 'contact' }, { id: '2', role: 'admin' }, { id: '3', role: 'owner', name: 'x' }, { id: 'a b', role: 'owner' }, { id: '5', role: 'owner' }, { id: '5', role: 'owner' }];
    const parsed = parseConfig({ ...ROSTER, connectors: { phone: { senders } } });
    assert.deepEqual(paths(parsed.issues), ['connectors.phone.senders[0].role', 'connectors.phone.senders[1].role', 'connectors.phone.senders[2]', 'connectors.phone.senders[3].id', 'connectors.phone.senders[5].id']);
    assert.match(parsed.issues[0]?.message ?? '', /contact senders wait for their own review/);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, connectors: { phone: { senders: 'me' } } }).issues), ['connectors.phone.senders']);
  });

  it('refuses more connector sections than the limit', () => {
    const many = Object.fromEntries(Array.from({ length: CONNECTOR_LIMITS.maxConnectors + 1 }, (_, index) => [`c${index}`, {}]));
    const parsed = parseConfig({ ...ROSTER, connectors: many });
    assert.deepEqual(paths(parsed.issues), ['connectors']);
    assert.match(parsed.issues[0]?.message ?? '', /names 17 connectors; at most 16/);
    assert.deepEqual(parsed.config.connectors, {});
    const atLimit = Object.fromEntries(Object.entries(many).slice(0, CONNECTOR_LIMITS.maxConnectors));
    assert.equal(Object.keys(parseConfig({ ...ROSTER, connectors: atLimit }).config.connectors).length, CONNECTOR_LIMITS.maxConnectors);
  });

  it('pins no terminal host by default', () => {
    assert.deepEqual(parseConfig(ROSTER).config.terminalHosts, {});
  });

  it('reads a terminal host of one file and one of a manifest, with no arguments unless given', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      terminalHosts: { term: { path: '/opt/term/host', sha256: HOST_SHA }, 'other-term': { manifest: 'C:/term/teamrig-host.json', sha256: HOST_SHA, args: ['--serve'] } },
    });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.terminalHosts, {
      term: { path: '/opt/term/host', sha256: HOST_SHA, args: [] },
      'other-term': { manifest: 'C:/term/teamrig-host.json', sha256: HOST_SHA, args: ['--serve'] },
    });
  });

  it('leaves out a terminal host on half a pin, as an issue', () => {
    const wrong: readonly (readonly [string, unknown, string])[] = [
      ['Term', { path: '/opt/host', sha256: HOST_SHA }, 'terminalHosts.Term'],
      ['term', 'host', 'terminalHosts.term'],
      ['term', { sha256: HOST_SHA }, 'terminalHosts.term'],
      ['term', { path: '/opt/host', manifest: '/opt/teamrig-host.json', sha256: HOST_SHA }, 'terminalHosts.term'],
      ['term', { path: 'host', sha256: HOST_SHA }, 'terminalHosts.term.path'],
      ['term', { manifest: 'teamrig-host.json', sha256: HOST_SHA }, 'terminalHosts.term.manifest'],
      ['term', { path: '/opt/host' }, 'terminalHosts.term.sha256'],
      ['term', { path: '/opt/host', sha256: HOST_SHA.toUpperCase() }, 'terminalHosts.term.sha256'],
      ['term', { path: '/opt/host', sha256: HOST_SHA, args: 'x' }, 'terminalHosts.term.args'],
    ];
    for (const [name, pin, at] of wrong) {
      const parsed = parseConfig({ ...ROSTER, terminalHosts: { [name]: pin } });
      assert.deepEqual([paths(parsed.issues), parsed.config.terminalHosts], [[at], {}], JSON.stringify(pin));
    }
  });

  it("reads whether a terminal host runs as the team's copy, and the pin before it", () => {
    const previous = { manifest: '/opt/term/teamrig-host.json', sha256: 'b'.repeat(64), args: ['--old'] };
    const { config, issues } = parseConfig({ ...ROSTER, terminalHosts: { term: { path: '/opt/term/host', sha256: HOST_SHA, staged: true, previous } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.terminalHosts, { term: { path: '/opt/term/host', sha256: HOST_SHA, args: [], staged: true, previous } });
    const plain = parseConfig({ ...ROSTER, terminalHosts: { term: { path: '/opt/term/host', sha256: HOST_SHA, staged: false } } });
    assert.deepEqual([plain.issues, plain.config.terminalHosts], [[], { term: { path: '/opt/term/host', sha256: HOST_SHA, args: [] } }]);
  });

  it('leaves out a terminal host whose pin before it, or whose copy mark, is wrong, as an issue', () => {
    const host = { path: '/opt/host', sha256: HOST_SHA };
    const wrong: readonly (readonly [unknown, string])[] = [
      [{ ...host, staged: 'yes' }, 'terminalHosts.term.staged'],
      [{ ...host, previous: 'old' }, 'terminalHosts.term.previous'],
      [{ ...host, previous: { path: '/opt/host' } }, 'terminalHosts.term.previous.sha256'],
      [{ ...host, previous: { path: 'host', sha256: HOST_SHA } }, 'terminalHosts.term.previous.path'],
    ];
    for (const [pin, at] of wrong) {
      const parsed = parseConfig({ ...ROSTER, terminalHosts: { term: pin } });
      assert.deepEqual([paths(parsed.issues), parsed.config.terminalHosts], [[at], {}], JSON.stringify(pin));
    }
  });

  it('reads the variables a terminal host keeps secret, of the pin and of the one before it, and an empty list as none', () => {
    const host = { path: '/opt/term/host', sha256: HOST_SHA };
    const read = (pin: unknown): unknown => {
      const { config, issues } = parseConfig({ ...ROSTER, terminalHosts: { term: pin } });
      assert.deepEqual(issues, []);
      return config.terminalHosts['term'];
    };
    // Which names teamrig never takes may grow, so a config that holds one still loads (core/secret-env.ts).
    const listed = { ...host, args: [], secretEnv: ['TERM_KEY', 'PATH'] };
    assert.deepEqual(read({ ...listed, previous: { ...host, secretEnv: ['OLD_KEY'] } }), { ...listed, previous: { ...host, args: [], secretEnv: ['OLD_KEY'] } });
    assert.deepEqual(read({ ...host, secretEnv: [] }), { ...host, args: [] });
  });

  it('leaves out a terminal host whose list of secret variables is wrong, as an issue', () => {
    const host = { path: '/opt/host', sha256: HOST_SHA };
    const names = (count: number): readonly string[] => Array.from({ length: count }, (_, index) => `KEY_${index}`);
    const wrong: readonly (readonly [unknown, string])[] = [
      [{ ...host, secretEnv: 'TERM_KEY' }, 'terminalHosts.term.secretEnv'],
      [{ ...host, secretEnv: ['TERM-KEY'] }, 'terminalHosts.term.secretEnv[0]'],
      [{ ...host, secretEnv: ['A'.repeat(65)] }, 'terminalHosts.term.secretEnv[0]'],
      [{ ...host, secretEnv: names(TERMINAL_HOST_LIMITS.maxSecretEnv + 1) }, 'terminalHosts.term.secretEnv'],
      [{ ...host, previous: { ...host, secretEnv: [7] } }, 'terminalHosts.term.previous.secretEnv[0]'],
    ];
    for (const [pin, at] of wrong) {
      const parsed = parseConfig({ ...ROSTER, terminalHosts: { term: pin } });
      assert.deepEqual([paths(parsed.issues), parsed.config.terminalHosts], [[at], {}], JSON.stringify(pin));
    }
    assert.deepEqual(parseConfig({ ...ROSTER, terminalHosts: { term: { ...host, secretEnv: names(TERMINAL_HOST_LIMITS.maxSecretEnv) } } }).issues, []);
  });

  it('refuses more terminal hosts than the limit', () => {
    const many = Object.fromEntries(Array.from({ length: TERMINAL_HOST_LIMITS.maxHosts + 1 }, (_, index) => [`t${index}`, { path: '/opt/host', sha256: HOST_SHA }]));
    const parsed = parseConfig({ ...ROSTER, terminalHosts: many });
    assert.deepEqual([paths(parsed.issues), parsed.config.terminalHosts], [['terminalHosts'], {}]);
    const atLimit = Object.fromEntries(Object.entries(many).slice(0, TERMINAL_HOST_LIMITS.maxHosts));
    assert.equal(Object.keys(parseConfig({ ...ROSTER, terminalHosts: atLimit }).config.terminalHosts).length, TERMINAL_HOST_LIMITS.maxHosts);
  });

  it('takes as a connector id exactly what an adapter may declare as its id', () => {
    assert.equal(CONNECTOR_LIMITS.idPattern.source, ADAPTER_ID.source);
    assert.equal(CONNECTOR_LIMITS.idPattern.flags, ADAPTER_ID.flags);
  });

  it('reads each area label\'s session with the label in lowercase, in the config\'s order', () => {
    const { config, issues } = parseConfig({ ...ROSTER, github: { areaOwners: { 'Area:CLI': 'bravo', 'area:docs': 'alpha', bug: 'bravo' } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(Object.entries(config.github.areaOwners), [
      ['area:cli', 'bravo'],
      ['area:docs', 'alpha'],
      ['bug', 'bravo'],
    ]);
    assert.equal(parseConfig({ ...ROSTER, github: { areaOwners: { ['y'.repeat(GITHUB_LABEL_MAX_LENGTH)]: 'alpha' } } }).issues.length, 0);
  });

  it("reads each area label's paths, the label in lowercase, and defaults to none", () => {
    assert.deepEqual(parseConfig(ROSTER).config.github.areaPaths, {});
    const { config, issues } = parseConfig({
      ...ROSTER,
      github: { areaOwners: { 'area:guard': 'alpha', 'area:docs': 'bravo' }, areaPaths: { 'Area:Guard': ['src/guard/**', 'acme/web:docs/guard.md'], 'area:docs': ['*.md'] } },
    });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.github.areaPaths, { 'area:guard': ['src/guard/**', 'acme/web:docs/guard.md'], 'area:docs': ['*.md'] });
  });

  it('reports an area label github.areaOwners lacks, one listed twice, an empty list, a bad glob or too many, leaving each out', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      github: {
        areaOwners: { 'area:guard': 'alpha', 'area:docs': 'bravo' },
        areaPaths: { 'area:web': ['src/**'], constructor: ['src/**'], 'area:docs': [], 'area:guard': ['src/**', '', 'acme/web:', 'a\nb', 'x'.repeat(241)], 'AREA:GUARD': ['lib/**'] },
      },
    });
    // Each message without the value it quotes, which the reader's own tests hold.
    assert.deepEqual(
      issues.map((issue) => `${issue.path}: ${issue.message.replace(/(, got | \(got ).*$/s, '')}`),
      [
        'github.areaPaths.area:web: is no label of github.areaOwners: name the session that owns it there first',
        'github.areaPaths.constructor: is no label of github.areaOwners: name the session that owns it there first',
        'github.areaPaths.area:docs: lists no path: name the globs of the paths the area holds, or leave the label out',
        'github.areaPaths.area:guard[1]: expected a non-empty string',
        'github.areaPaths.area:guard[2]: expected a path glob after the repository',
        'github.areaPaths.area:guard[3]: expected a single line',
        'github.areaPaths.area:guard[4]: expected at most 240 characters',
        'github.areaPaths.AREA:GUARD: is listed twice',
      ],
    );
    assert.deepEqual(config.github.areaPaths, { 'area:guard': ['src/**'] });
    const many = parseConfig({ ...ROSTER, github: { areaOwners: { 'area:guard': 'alpha' }, areaPaths: { 'area:guard': Array.from({ length: 65 }, (_, index) => `src/${index}/**`) } } });
    assert.deepEqual(many.issues.map((issue) => issue.path), ['github.areaPaths.area:guard']);
    assert.deepEqual(many.config.github.areaPaths, {});
  });

  it('reports a blank, multi-line or long area label, an unknown session, a session that is no name and a label listed twice', () => {
    const long = 'x'.repeat(GITHUB_LABEL_MAX_LENGTH + 1);
    const { config, issues } = parseConfig({
      ...ROSTER,
      github: { areaOwners: { ' ': 'alpha', 'area:\ncli': 'alpha', [long]: 'alpha', 'area:web': 'zulu', 'area:api': 7, 'area:cli': 'bravo', 'AREA:CLI': 'alpha' } },
    });
    assert.deepEqual(
      paths(issues),
      [' ', 'area:\ncli', long, 'area:web', 'area:api', 'AREA:CLI'].map((label) => `github.areaOwners.${label}`),
    );
    assert.deepEqual(config.github.areaOwners, { 'area:cli': 'bravo' });
  });

  it('reads each listed repository\'s session in lowercase, and reports one not listed, an unknown session or a repeat', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      github: { repos: ['acme/web', 'acme/api'], sessions: { 'Acme/Web': 'bravo', 'acme/other': 'alpha', 'acme/api': 'zulu', 'ACME/web': 'alpha' } },
    });
    assert.deepEqual(paths(issues), ['github.sessions.acme/other', 'github.sessions.acme/api', 'github.sessions.ACME/web']);
    assert.deepEqual(config.github.sessions, { 'acme/web': 'bravo' });
  });

  it('reports a wrong repository, a repository listed twice, a wrong login and an unknown session', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      github: {
        repos: ['acme', 'acme/web/extra', 'acme/web', 'ACME/web'],
        owners: { 'octo_cat': 'bravo', hubot: 'zulu', monalisa: 'alpha', MonaLisa: 'bravo', octocat: 7 },
      },
    });
    assert.deepEqual(paths(issues), [
      'github.repos[0]',
      'github.repos[1]',
      'github.repos',
      'github.owners.octo_cat',
      'github.owners.hubot',
      'github.owners.MonaLisa',
      'github.owners.octocat',
    ]);
    assert.deepEqual(config.github.repos, ['acme/web']);
    assert.deepEqual(config.github.owners, { monalisa: 'alpha' });
  });

  it('reports every wrong field with its path and falls back to the default', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      messages: { maxLines: 'ten' },
      lock: { ttlMs: 10 },
      skills: 'none',
      budget: { enabled: 'yes' },
      delivery: { schedule: { queueCutoffUtc: '24:00' } },
    });
    assert.deepEqual(paths(issues).sort(), [
      'budget.enabled',
      'delivery.schedule.queueCutoffUtc',
      'lock.ttlMs',
      'messages.maxLines',
      'skills',
    ]);
    const maxLines = issues.find((issue) => issue.path === 'messages.maxLines');
    assert.equal(maxLines?.message, 'expected an integer from 3 to 50, got "ten"');
    assert.equal(config.messages.maxLines, 10);
    assert.equal(config.lock.ttlMs, 300_000);
    assert.equal(config.skills.maxPerArea, 8);
    assert.equal(config.budget.enabled, false);
  });

  it('reads the context file budgets, from their defaults and within their bounds', () => {
    assert.deepEqual(parseConfig(ROSTER).config.contextFiles, {
      maxClaudeMdChars: 12_000,
      maxMemoryIndexChars: 6_000,
      maxSkillListingChars: 4_000,
      maxSessionListsChars: 16_000,
    });
    const { config, issues } = parseConfig({
      ...ROSTER,
      contextFiles: { maxClaudeMdChars: 20_000, maxMemoryIndexChars: 499, maxSessionListsChars: 30_000 },
    });
    assert.deepEqual(config.contextFiles, {
      maxClaudeMdChars: 20_000,
      maxMemoryIndexChars: 6_000,
      maxSkillListingChars: 4_000,
      maxSessionListsChars: 30_000,
    });
    assert.deepEqual(paths(issues), ['contextFiles.maxMemoryIndexChars']);
  });

  it('reads the memory audit window and procedure reads, from their defaults and within their bounds (T7279)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.memory, { auditDays: 14, procedureReads: 5 });
    assert.deepEqual(parseConfig({ ...ROSTER, memory: { auditDays: 30, procedureReads: 3 } }).config.memory, { auditDays: 30, procedureReads: 3 });
    const { config, issues } = parseConfig({ ...ROSTER, memory: { auditDays: 93, procedureReads: 0 } });
    assert.deepEqual(config.memory, { auditDays: 14, procedureReads: 5 });
    assert.deepEqual(paths(issues), ['memory.auditDays', 'memory.procedureReads']);
  });

  it("reads the project's range rules, refusing an area that is none of the team's sessions (T391)", () => {
    assert.deepEqual(parseConfig(ROSTER).config.policy, { rules: [] });
    const { config, issues } = parseConfig({
      ...ROSTER,
      policy: { rules: [{ effort: { highest: 'high' } }, { area: 'bravo', kind: 'lookup', model: { usual: 'small' } }, { area: 'zulu', effort: { usual: 'low' } }] },
    });
    assert.deepEqual(config.policy, { rules: [{ effort: { highest: 'high' } }, { area: 'bravo', kind: 'lookup', model: { usual: 'small' } }] });
    assert.deepEqual(paths(issues), ['policy.rules[2].area']);
  });

  it('refuses a blocker allowance under an hour and keeps the default (T4329)', () => {
    const { config, issues } = parseConfig({ ...ROSTER, register: { check: { blockerOpenAfterHours: 0 } } });
    assert.equal(config.register.check.blockerOpenAfterHours, 4);
    assert.deepEqual(paths(issues), ['register.check.blockerOpenAfterHours']);
  });

  it('keeps valid overrides', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      roles: { lead: 'alpha', deliveryOwner: 'bravo', securityReviewer: 'bravo' },
      register: { priorities: [{ id: 1, name: 'now' }], goalPattern: '^G\\d+$', requireNoteOn: ['waiting'], check: { prioritySkipAfterHours: 12, caseDraftAfterHours: 6, blockerOpenAfterHours: 2, maxSelfMadePerDay: 0, goalProgressDays: 2, overSizeMultiple: 1.5 } },
      delivery: { schedule: { queueCutoffUtc: '22:30' } },
      budget: { enabled: true, targetPct: 95 },
      paths: { inbox: '/srv/team/inbox' },
    });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.roles, { lead: 'alpha', deliveryOwner: 'bravo', securityReviewer: 'bravo' });
    assert.deepEqual(config.register.priorities, [{ id: 1, name: 'now' }]);
    assert.equal(config.register.goalPattern, '^G\\d+$');
    assert.deepEqual(config.register.requireNoteOn, ['waiting']);
    assert.deepEqual(config.register.check, {
      staleAfterHours: 72,
      notPickedUpAfterHours: 24,
      prioritySkipAfterHours: 12,
      caseDraftAfterHours: 6,
      blockerOpenAfterHours: 2,
      maxSelfMadePerDay: 0,
      goalProgressDays: 2,
      overSizeMultiple: 1.5,
      leftoverBranches: 25,
      runawayCpuMinutes: 30,
      weekLengthDays: 7,
      stopgapFiles: ['CLAUDE.md', '.claude/rules'],
    });
    assert.deepEqual(config.delivery.schedule, { queueCutoffUtc: '22:30' });
    assert.deepEqual(config.budget, { ...DEFAULT_BUDGET, enabled: true, targetPct: 95 });
    assert.deepEqual(config.paths, { inbox: '/srv/team/inbox' });
  });

  it('reads how busy the host may be for something new to start, and refuses a share under half or over all of its CPU (T8427)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.host, { cpuMaxPct: 95 });
    assert.deepEqual(parseConfig({ ...ROSTER, host: { cpuMaxPct: 80 } }).config.host, { cpuMaxPct: 80 });
    for (const cpuMaxPct of [49, 101, '95']) {
      const bad = parseConfig({ ...ROSTER, host: { cpuMaxPct } });
      assert.deepEqual([paths(bad.issues), bad.config.host], [['host.cpuMaxPct'], { cpuMaxPct: 95 }], String(cpuMaxPct));
    }
  });

  it('names host.cpuMaxPct for the two queue keys it replaced, keeping the rest of the config (T8427)', () => {
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { queue: { busyIdleCpuPct: 10, cpuWaitMinutes: 60, waitMinutes: 90 } } });
    assert.deepEqual(paths(issues), ['delivery.queue.busyIdleCpuPct', 'delivery.queue.cpuWaitMinutes']);
    issues.forEach((issue) => assert.match(issue.message, /^is no longer read: host\.cpuMaxPct says .*; delete it$/));
    assert.equal(config.delivery.queue.waitMinutes, 90);
  });

  it('keeps the delivery folder, host lock and queued step limits', () => {
    const delivery = {
      dir: 'data/deploys',
      queue: { lockPath: 'data/deploys/host.lock', lockTtlMinutes: 90, maxRunMinutes: 80, smallMaxRunMinutes: 80, waitMinutes: 0, memorySampleSeconds: 0, memoryFloorMb: 0, smallReserveMb: 512, heavyReserveMb: 1024, admission: 'serial', agingMinutes: 0, memoryPassMinutes: 0, perSessionRunning: 0, maxHeavyParallel: 3, maxSmallParallel: 6, heavyIdleCpuPct: 0, allCoreKinds: [], waitOnAfter: false, afterAlertMinutes: 45 },
      wait: { pollSeconds: 5, maxMinutes: 0 },
      checkTimeoutSeconds: 45,
      passEnv: ['NPM_TOKEN', 'gh_token'],
      freezes: { maxMinutes: 90 },
      stablePeriods: { settleMinutes: 10, targetSettleMinutes: {}, assumedDeployMinutes: 5, minMinutes: 30 },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.delivery, { ...delivery, schedule: {}, branches: DEFAULT_BRANCHES, repos: {} });
  });

  it('passes no credential variable on until delivery.passEnv names it, and refuses a name that is not a variable', () => {
    assert.deepEqual(parseConfig(ROSTER).config.delivery.passEnv, []);
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { passEnv: ['NPM_TOKEN', 'NPM TOKEN', '', 'A'.repeat(65), 7] } });
    assert.deepEqual(config.delivery.passEnv, ['NPM_TOKEN']);
    assert.deepEqual(
      issues.map((issue) => issue.path),
      ['delivery.passEnv[1]', 'delivery.passEnv[2]', 'delivery.passEnv[3]', 'delivery.passEnv[4]'],
    );
    assert.match(issues[0]?.message ?? '', /expected a variable name/);
    assert.deepEqual(
      parseConfig({ ...ROSTER, delivery: { passEnv: Array.from({ length: 33 }, (_, index) => `TOKEN_${index}`) } }).issues.map((issue) => issue.path),
      ['delivery.passEnv'],
    );
  });

  it('names new branches by Conventional Branch when delivery.branches is absent (T2690)', () => {
    const { config } = parseConfig(ROSTER);
    assert.deepEqual(config.delivery.branches, { pattern: '{type}/{id}-{slug}', typePatterns: {}, itemTypes: { task: 'feat', bug: 'fix', design: 'docs' }, classes: {}, slugMax: 40, enforce: true });
  });

  it("keeps the team's branch pattern, per-type patterns, type maps and slug cap, item types over the defaults", () => {
    const branches = {
      pattern: '{session}/{id}-{slug}',
      typePatterns: { release: 'release/{id}', docs: 'docs/{id}-{slug}' },
      itemTypes: { bug: 'bugfix' },
      classes: { Improvements: 'chore', 'Tech debt': 'refactor' },
      slugMax: 24,
      enforce: false,
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { branches } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.delivery.branches, { ...branches, itemTypes: { task: 'feat', bug: 'bugfix', design: 'docs' } });
  });

  it('reports a bad branch pattern, type, key or slug cap, keeping each default', () => {
    const branches = {
      pattern: '{type}/{slug}',
      typePatterns: { Release: 'release/{id}', hotfix: 'hotfix/{name}', docs: 'docs/{id}-{slug}' },
      itemTypes: { epic: 'feat', task: 'Feat', bug: 'fix' },
      classes: { '9lives': 'chore', Improvements: 'chore/x', Roadmap: 'feat' },
      slugMax: 7,
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { branches } });
    assert.deepEqual(paths(issues).sort(), [
      'delivery.branches.classes.9lives',
      'delivery.branches.classes.Improvements',
      'delivery.branches.itemTypes.epic',
      'delivery.branches.itemTypes.task',
      'delivery.branches.pattern',
      'delivery.branches.slugMax',
      'delivery.branches.typePatterns.Release',
      'delivery.branches.typePatterns.hotfix',
    ]);
    assert.match(issues.find((issue) => issue.path === 'delivery.branches.pattern')?.message ?? '', /needs \{id\} exactly once/);
    assert.match(issues.find((issue) => issue.path === 'delivery.branches.itemTypes.epic')?.message ?? '', /is no item type \(task, bug, design\)/);
    assert.deepEqual(config.delivery.branches, { ...DEFAULT_BRANCHES, typePatterns: { docs: 'docs/{id}-{slug}' }, classes: { Roadmap: 'feat' } });
  });

  it('cuts a queued step longer than its lock less 10 minutes to fit, and says so', () => {
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { queue: { lockTtlMinutes: 60, maxRunMinutes: 55 } } });
    assert.deepEqual(paths(issues), ['delivery.queue.maxRunMinutes']);
    assert.equal(config.delivery.queue.maxRunMinutes, 50);
  });

  it('fits the default queued step limit to a short lock without an issue', () => {
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { queue: { lockTtlMinutes: 30 } } });
    assert.deepEqual(issues, []);
    assert.equal(config.delivery.queue.maxRunMinutes, 20);
  });

  it('cuts a small step limit longer than a step to it, and says so', () => {
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { queue: { maxRunMinutes: 30, smallMaxRunMinutes: 40 } } });
    assert.deepEqual(paths(issues), ['delivery.queue.smallMaxRunMinutes']);
    assert.equal(config.delivery.queue.smallMaxRunMinutes, 30);
  });

  it('reads whether a merge or ship step waits on its after-links, and when a long wait alerts the lead', () => {
    const kept = parseConfig({ ...ROSTER, delivery: { queue: { waitOnAfter: false, afterAlertMinutes: 30 } } });
    assert.deepEqual(kept.issues, []);
    assert.equal(kept.config.delivery.queue.waitOnAfter, false);
    assert.equal(kept.config.delivery.queue.afterAlertMinutes, 30);
    const bad = parseConfig({ ...ROSTER, delivery: { queue: { waitOnAfter: 'yes', afterAlertMinutes: 0 } } });
    assert.deepEqual(paths(bad.issues), ['delivery.queue.waitOnAfter', 'delivery.queue.afterAlertMinutes']);
    assert.equal(bad.config.delivery.queue.waitOnAfter, true);
    assert.equal(bad.config.delivery.queue.afterAlertMinutes, 120);
  });

  it('fits the default small step limit to a short step limit without an issue', () => {
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { queue: { maxRunMinutes: 5 } } });
    assert.deepEqual(issues, []);
    assert.equal(config.delivery.queue.smallMaxRunMinutes, 5);
  });

  it('reads the reset blackout and the repositories teamrig merge merges into, each repository from its defaults', () => {
    const delivery = {
      schedule: { queueCutoffUtc: '22:30', resetBlackoutHours: 4 },
      repos: {
        api: { mainCheckout: 'C:/src/api', deploysOnPush: ['cloud-api'], updateMainCheckout: true },
        web: { mainCheckout: 'repos/web', dependencyGate: true },
      },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.delivery.schedule, delivery.schedule);
    assert.deepEqual(config.delivery.repos, {
      api: { mainCheckout: 'C:/src/api', deploysOnPush: ['cloud-api'], dependencyGate: false, reviewGate: false, decisionRecordGate: false, updateMainCheckout: true },
      web: { mainCheckout: 'repos/web', deploysOnPush: [], dependencyGate: true, reviewGate: false, decisionRecordGate: false, updateMainCheckout: false },
    });
  });

  it('reads the dependency check a gated repository runs, and reports one that never runs or is no program', () => {
    const check = ['node', 'tools/check-change.ts'];
    const repos = {
      gated: { mainCheckout: 'repos/gated', dependencyGate: true, dependencyCheck: check },
      open: { mainCheckout: 'repos/open', dependencyCheck: check },
      bad: { mainCheckout: 'repos/bad', dependencyGate: true, dependencyCheck: 'node check.ts' },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos } });
    assert.deepEqual(paths(issues).sort(), ['delivery.repos.bad.dependencyCheck', 'delivery.repos.open.dependencyCheck']);
    assert.match(issues.find((issue) => issue.path === 'delivery.repos.open.dependencyCheck')?.message ?? '', /runs only with dependencyGate true/);
    assert.deepEqual(config.delivery.repos['gated'], { mainCheckout: 'repos/gated', deploysOnPush: [], dependencyGate: true, dependencyCheck: check, reviewGate: false, decisionRecordGate: false, updateMainCheckout: false });
    assert.equal(config.delivery.repos['bad']?.dependencyCheck, undefined);
  });

  it('reads the review check a gated repository runs, and reports one that never runs or is no program', () => {
    const check = ['node', 'tools/review-change.ts'];
    const repos = {
      gated: { mainCheckout: 'repos/gated', reviewGate: true, reviewCheck: check },
      open: { mainCheckout: 'repos/open', reviewCheck: check },
      bad: { mainCheckout: 'repos/bad', reviewGate: true, reviewCheck: 'node review.ts' },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos } });
    assert.deepEqual(paths(issues).sort(), ['delivery.repos.bad.reviewCheck', 'delivery.repos.open.reviewCheck']);
    assert.match(issues.find((issue) => issue.path === 'delivery.repos.open.reviewCheck')?.message ?? '', /runs only with reviewGate true/);
    assert.deepEqual(config.delivery.repos['gated'], { mainCheckout: 'repos/gated', deploysOnPush: [], dependencyGate: false, reviewGate: true, reviewCheck: check, decisionRecordGate: false, updateMainCheckout: false });
    assert.equal(config.delivery.repos['bad']?.reviewGate, true);
    assert.equal(config.delivery.repos['bad']?.reviewCheck, undefined);
  });

  it('reads a repository’s docs folder and its decision record gate, off by default, and reports a blank folder or a gate that is no boolean (T1869)', () => {
    const repos = {
      local: { mainCheckout: 'repos/local', docsFolder: 'notes/docs', decisionRecordGate: true },
      outside: { mainCheckout: 'repos/outside', docsFolder: '/srv/docs-repo' },
      unset: { mainCheckout: 'repos/unset' },
      blank: { mainCheckout: 'repos/blank', docsFolder: ' ' },
      word: { mainCheckout: 'repos/word', decisionRecordGate: 'yes' },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos } });
    assert.deepEqual(paths(issues).sort(), ['delivery.repos.blank.docsFolder', 'delivery.repos.word.decisionRecordGate']);
    assert.deepEqual(config.delivery.repos['local'], { mainCheckout: 'repos/local', deploysOnPush: [], dependencyGate: false, reviewGate: false, docsFolder: 'notes/docs', decisionRecordGate: true, updateMainCheckout: false });
    assert.equal(config.delivery.repos['outside']?.docsFolder, '/srv/docs-repo');
    assert.equal(config.delivery.repos['outside']?.decisionRecordGate, false);
    assert.equal(config.delivery.repos['unset']?.docsFolder, undefined);
    assert.equal(config.delivery.repos['blank']?.docsFolder, undefined);
    assert.equal(config.delivery.repos['word']?.decisionRecordGate, false);
  });

  it('reads where a repository’s new worktrees go and their setup, and reports a blank folder or a setup that is no program (T1305)', () => {
    const setup = ['node', 'tools/link-modules.ts'];
    const repos = {
      set: { mainCheckout: 'repos/set', worktreeFolder: '../worktrees', worktreeSetup: setup },
      unset: { mainCheckout: 'repos/unset' },
      bad: { mainCheckout: 'repos/bad', worktreeFolder: ' ', worktreeSetup: 'node link.ts' },
      empty: { mainCheckout: 'repos/empty', worktreeSetup: [] },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos } });
    assert.deepEqual(paths(issues).sort(), ['delivery.repos.bad.worktreeFolder', 'delivery.repos.bad.worktreeSetup', 'delivery.repos.empty.worktreeSetup']);
    assert.deepEqual(config.delivery.repos['set'], { mainCheckout: 'repos/set', deploysOnPush: [], dependencyGate: false, reviewGate: false, decisionRecordGate: false, updateMainCheckout: false, worktreeFolder: '../worktrees', worktreeSetup: setup });
    assert.deepEqual(config.delivery.repos['unset'], { mainCheckout: 'repos/unset', deploysOnPush: [], dependencyGate: false, reviewGate: false, decisionRecordGate: false, updateMainCheckout: false });
    assert.equal(config.delivery.repos['bad']?.worktreeFolder, undefined);
    assert.equal(config.delivery.repos['bad']?.worktreeSetup, undefined);
  });

  it('reads the ship tool a service role may run, and reports a blank one (T2984)', () => {
    const repos = { set: { mainCheckout: 'repos/set', shipTool: '../.ship/tools/ship/ship.ts' }, unset: { mainCheckout: 'repos/unset' }, bad: { mainCheckout: 'repos/bad', shipTool: ' ' } };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos } });
    assert.deepEqual(paths(issues), ['delivery.repos.bad.shipTool']);
    assert.equal(config.delivery.repos['set']?.shipTool, '../.ship/tools/ship/ship.ts');
    assert.equal(config.delivery.repos['unset']?.shipTool, undefined);
    assert.equal(config.delivery.repos['bad']?.shipTool, undefined);
  });

  it('reads the checks a repository’s CI repeats, each list empty unless set, and reports a kind that is no check (T8429)', () => {
    const repos = {
      set: { mainCheckout: 'repos/set', ciRepeats: { kinds: ['build', 'test'], scripts: ['check'] } },
      some: { mainCheckout: 'repos/some', ciRepeats: { kinds: ['lint', 'push'], scripts: [' '] } },
      empty: { mainCheckout: 'repos/empty', ciRepeats: {} },
      unset: { mainCheckout: 'repos/unset' },
      bad: { mainCheckout: 'repos/bad', ciRepeats: ['test'] },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos } });
    assert.deepEqual(paths(issues).sort(), ['delivery.repos.bad.ciRepeats', 'delivery.repos.some.ciRepeats.kinds[1]', 'delivery.repos.some.ciRepeats.scripts[0]']);
    assert.deepEqual(
      ['set', 'some', 'empty', 'unset', 'bad'].map((name) => config.delivery.repos[name]?.ciRepeats),
      [{ kinds: ['build', 'test'], scripts: ['check'] }, { kinds: ['lint'], scripts: [] }, { kinds: [], scripts: [] }, undefined, undefined],
    );
  });

  it('reads a repository’s merge command, and leaves out one that is not a program with its arguments', () => {
    const command = ['node', 'tools/merge.ts'];
    const repos = {
      forge: { mainCheckout: 'repos/forge', merge: { command } },
      push: { mainCheckout: 'repos/push' },
      text: { mainCheckout: 'repos/text', merge: { command: 'node merge.ts' } },
      empty: { mainCheckout: 'repos/empty', merge: {} },
      bare: { mainCheckout: 'repos/bare', merge: ['node', 'merge.ts'] },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos } });
    assert.deepEqual(paths(issues).sort(), ['delivery.repos.bare.merge', 'delivery.repos.empty.merge.command', 'delivery.repos.text.merge.command']);
    assert.deepEqual(config.delivery.repos['forge'], { mainCheckout: 'repos/forge', deploysOnPush: [], dependencyGate: false, reviewGate: false, decisionRecordGate: false, updateMainCheckout: false, merge: { command, remote: 'origin', checks: 'full' } });
    assert.equal(config.delivery.repos['push']?.merge, undefined);
    assert.equal(config.delivery.repos['text']?.merge, undefined);
    assert.equal(config.delivery.repos['empty']?.merge, undefined);
    assert.equal(config.delivery.repos['bare']?.merge, undefined);
  });

  it('reads the remote a merge command merges into, and refuses one git could read as an option or a range', () => {
    const command = ['node', 'tools/merge.ts'];
    const repos = {
      fork: { mainCheckout: 'repos/fork', merge: { command, remote: 'upstream' } },
      dotted: { mainCheckout: 'repos/dotted', merge: { command, remote: 'my.Remote_2' } },
      option: { mainCheckout: 'repos/option', merge: { command, remote: '-x' } },
      spaced: { mainCheckout: 'repos/spaced', merge: { command, remote: 'a b' } },
      range: { mainCheckout: 'repos/range', merge: { command, remote: 'a..b' } },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos } });
    assert.deepEqual(paths(issues).sort(), ['delivery.repos.option.merge.remote', 'delivery.repos.range.merge.remote', 'delivery.repos.spaced.merge.remote']);
    assert.match(issues.find((issue) => issue.path === 'delivery.repos.option.merge.remote')?.message ?? '', /expected a git remote name/);
    assert.deepEqual(config.delivery.repos['fork']?.merge, { command, remote: 'upstream', checks: 'full' });
    assert.deepEqual(config.delivery.repos['dotted']?.merge, { command, remote: 'my.Remote_2', checks: 'full' });
    assert.deepEqual(config.delivery.repos['option']?.merge, { command, remote: 'origin', checks: 'full' });
  });

  it('reads the checks a merge command runs, full unless set, and refuses any other value (T3421)', () => {
    const command = ['node', 'tools/merge.ts'];
    const repos = {
      unset: { mainCheckout: 'repos/unset', merge: { command } },
      full: { mainCheckout: 'repos/full', merge: { command, checks: 'full' } },
      changed: { mainCheckout: 'repos/changed', merge: { command, checks: 'changed' } },
      odd: { mainCheckout: 'repos/odd', merge: { command, checks: 'none' } },
      number: { mainCheckout: 'repos/number', merge: { command, checks: 1 } },
    };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos } });
    assert.deepEqual(paths(issues).sort(), ['delivery.repos.number.merge.checks', 'delivery.repos.odd.merge.checks']);
    assert.match(issues.find((issue) => issue.path === 'delivery.repos.odd.merge.checks')?.message ?? '', /expected one of full, changed/);
    assert.equal(config.delivery.repos['unset']?.merge?.checks, 'full');
    assert.equal(config.delivery.repos['full']?.merge?.checks, 'full');
    assert.equal(config.delivery.repos['changed']?.merge?.checks, 'changed');
    assert.equal(config.delivery.repos['odd']?.merge?.checks, 'full');
    assert.equal(config.delivery.repos['number']?.merge?.checks, 'full');
  });

  it('reads a repository’s deploy, its checks and afterPull hooks from their defaults', () => {
    const deploy = { targets: ['cloud-api'], checks: [{ name: 'flow', command: ['node', 'checks/flow.js', '--quiet'] }], command: ['node', 'deploy.js'] };
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { repos: { api: { mainCheckout: 'C:/src/api', deploy }, web: { mainCheckout: 'C:/src/web', deploy: { command: ['npm', 'run', 'deploy'] } } } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.delivery.repos['api']?.deploy, { ...deploy, afterPull: [] });
    assert.deepEqual(config.delivery.repos['web']?.deploy, { targets: [], checks: [], afterPull: [], command: ['npm', 'run', 'deploy'] });
  });

  it('reads a deploy’s dependency install, and leaves out one that is not a program with its arguments', () => {
    const install = ['npm', 'ci', '--ignore-scripts'];
    const { config, issues } = parseConfig({
      ...ROSTER,
      delivery: { repos: { api: { mainCheckout: 'C:/src/api', deploy: { dependencyInstall: install, command: ['node', 'deploy.js'] } }, web: { mainCheckout: 'C:/src/web', deploy: { dependencyInstall: 'npm ci', command: ['node', 'deploy.js'] } } } },
    });
    assert.deepEqual(paths(issues), ['delivery.repos.web.deploy.dependencyInstall']);
    assert.deepEqual(config.delivery.repos['api']?.deploy?.dependencyInstall, install);
    assert.deepEqual(config.delivery.repos['web']?.deploy, { targets: [], checks: [], afterPull: [], command: ['node', 'deploy.js'] });
  });

  it('leaves out a deploy with no command, and a check or hook that is not a program with its arguments', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      delivery: {
        checkTimeoutSeconds: 0,
        freezes: { maxMinutes: 1441 },
        repos: {
          api: { mainCheckout: 'C:/src/api', deploy: { targets: ['cloud-api'] } },
          web: {
            mainCheckout: 'C:/src/web',
            deploy: { checks: [{ name: 'Flow', command: ['node', 'flow.js'] }, { name: 'load', command: [] }, 'node load.js'], afterPull: [['npm', ''], 'npm ci'], command: ['node', 'deploy.js'] },
          },
        },
      },
    });
    assert.deepEqual(paths(issues).sort(), [
      'delivery.checkTimeoutSeconds',
      'delivery.freezes.maxMinutes',
      'delivery.repos.api.deploy.command',
      'delivery.repos.web.deploy.afterPull[0][1]',
      'delivery.repos.web.deploy.afterPull[1]',
      'delivery.repos.web.deploy.checks[0].name',
      'delivery.repos.web.deploy.checks[1].command',
      'delivery.repos.web.deploy.checks[2]',
    ]);
    assert.equal(config.delivery.repos['api']?.deploy, undefined);
    assert.deepEqual(config.delivery.repos['web']?.deploy, { targets: [], checks: [], afterPull: [], command: ['node', 'deploy.js'] });
    assert.equal(config.delivery.checkTimeoutSeconds, 20);
    assert.equal(config.delivery.freezes.maxMinutes, 120);
  });

  it('reads a settle time for each target a repository deploys, and reports the rest', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      delivery: {
        stablePeriods: { settleMinutes: 1441, minMinutes: 0, targetSettleMinutes: { 'cloud-api': 10, workers: 45, Bad: 5, 'cloud-web': -1 } },
        repos: { api: { mainCheckout: 'C:/src/api', deploysOnPush: ['cloud-api', 'cloud-web'] } },
      },
    });
    assert.deepEqual(paths(issues).sort(), [
      'delivery.stablePeriods.minMinutes',
      'delivery.stablePeriods.settleMinutes',
      'delivery.stablePeriods.targetSettleMinutes.Bad',
      'delivery.stablePeriods.targetSettleMinutes.cloud-web',
      'delivery.stablePeriods.targetSettleMinutes.workers',
    ]);
    assert.deepEqual(config.delivery.stablePeriods, { settleMinutes: 30, targetSettleMinutes: { 'cloud-api': 10 }, assumedDeployMinutes: 20, minMinutes: 15 });
  });

  it('leaves out a repository with no main checkout or a bad name, and reports a bad target, blackout or deploy wait', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      delivery: {
        schedule: { resetBlackoutHours: 0 },
        wait: { maxMinutes: 1441 },
        repos: { api: { deploysOnPush: ['cloud-api'] }, 'My Repo': { mainCheckout: '/src/x' }, web: 'C:/src/web', ok: { mainCheckout: '/src/ok', deploysOnPush: ['Cloud API'] } },
      },
    });
    assert.deepEqual(paths(issues).sort(), [
      'delivery.repos.My Repo',
      'delivery.repos.api.mainCheckout',
      'delivery.repos.ok.deploysOnPush[0]',
      'delivery.repos.web',
      'delivery.schedule.resetBlackoutHours',
      'delivery.wait.maxMinutes',
    ]);
    assert.deepEqual(config.delivery.repos, { ok: { mainCheckout: '/src/ok', deploysOnPush: [], dependencyGate: false, reviewGate: false, decisionRecordGate: false, updateMainCheckout: false } });
    assert.deepEqual(config.delivery.schedule, {});
    assert.equal(config.delivery.wait.maxMinutes, 60);
  });

  it('reports an empty delivery folder or lock path, limits out of range and an unknown admission word', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      delivery: { dir: ' ', queue: { lockPath: '', lockTtlMinutes: 5, waitMinutes: -1, memorySampleSeconds: 601, memoryFloorMb: -1, smallReserveMb: 1_048_577, heavyReserveMb: -1, admission: 'fifo', agingMinutes: 1441, memoryPassMinutes: 1441, perSessionRunning: -1, maxHeavyParallel: 0, maxSmallParallel: 65, heavyIdleCpuPct: 101 }, wait: { pollSeconds: 0 } },
    });
    assert.deepEqual(paths(issues).sort(), [
      'delivery.dir',
      'delivery.queue.admission',
      'delivery.queue.agingMinutes',
      'delivery.queue.heavyIdleCpuPct',
      'delivery.queue.heavyReserveMb',
      'delivery.queue.lockPath',
      'delivery.queue.lockTtlMinutes',
      'delivery.queue.maxHeavyParallel',
      'delivery.queue.maxSmallParallel',
      'delivery.queue.memoryFloorMb',
      'delivery.queue.memoryPassMinutes',
      'delivery.queue.memorySampleSeconds',
      'delivery.queue.perSessionRunning',
      'delivery.queue.smallReserveMb',
      'delivery.queue.waitMinutes',
      'delivery.wait.pollSeconds',
    ]);
    assert.equal(issues.find((issue) => issue.path === 'delivery.queue.admission')?.message, 'expected one of pipeline, serial (got "fifo")');
    assert.deepEqual(config.delivery, {
      schedule: {},
      queue: { lockTtlMinutes: 150, maxRunMinutes: 45, smallMaxRunMinutes: 10, waitMinutes: 60, memorySampleSeconds: 15, memoryFloorMb: 4096, smallReserveMb: 2048, heavyReserveMb: 2048, admission: 'pipeline', agingMinutes: 15, memoryPassMinutes: 15, perSessionRunning: 2, maxHeavyParallel: 2, maxSmallParallel: 4, heavyIdleCpuPct: 25, allCoreKinds: ['test', 'push', 'merge', 'ship'], waitOnAfter: true, afterAlertMinutes: 120 },
      wait: { pollSeconds: 30, maxMinutes: 60 },
      checkTimeoutSeconds: 20,
      passEnv: [],
      freezes: { maxMinutes: 120 },
      stablePeriods: { settleMinutes: 30, targetSettleMinutes: {}, assumedDeployMinutes: 20, minMinutes: 15 },
      branches: DEFAULT_BRANCHES,
      repos: {},
    });
  });

  it("reads the no-progress span in days, and falls back to the default past a compaction's retention, below 0 or for a fraction", () => {
    for (const goalProgressDays of [8, -1, 1.5]) {
      const { config, issues } = parseConfig({ ...ROSTER, register: { check: { goalProgressDays } } });
      assert.deepEqual(paths(issues), ['register.check.goalProgressDays'], String(goalProgressDays));
      assert.equal(config.register.check.goalProgressDays, 1);
    }
    assert.equal(parseConfig({ ...ROSTER, register: { check: { goalProgressDays: 0 } } }).config.register.check.goalProgressDays, 0);
  });

  it('reads the over-size multiple as a number from 0 to 10, and falls back to 2 outside it', () => {
    for (const overSizeMultiple of [11, -0.5]) {
      const { config, issues } = parseConfig({ ...ROSTER, register: { check: { overSizeMultiple } } });
      assert.deepEqual(paths(issues), ['register.check.overSizeMultiple'], String(overSizeMultiple));
      assert.equal(config.register.check.overSizeMultiple, 2);
    }
    assert.equal(parseConfig({ ...ROSTER, register: { check: { overSizeMultiple: 0 } } }).config.register.check.overSizeMultiple, 0);
  });

  it('reads the leftover branch count as a whole number from 0 to 10000, and falls back to 25 outside it (T6932)', () => {
    for (const leftoverBranches of [10001, -1, 2.5]) {
      const { config, issues } = parseConfig({ ...ROSTER, register: { check: { leftoverBranches } } });
      assert.deepEqual(paths(issues), ['register.check.leftoverBranches'], String(leftoverBranches));
      assert.equal(config.register.check.leftoverBranches, 25);
    }
    assert.equal(parseConfig({ ...ROSTER, register: { check: { leftoverBranches: 0 } } }).config.register.check.leftoverBranches, 0);
  });

  it('reads the runaway CPU limit as whole minutes from 0 to 10000, and falls back to 30 outside it (T7645)', () => {
    for (const runawayCpuMinutes of [10001, -1, 2.5]) {
      const { config, issues } = parseConfig({ ...ROSTER, register: { check: { runawayCpuMinutes } } });
      assert.deepEqual(paths(issues), ['register.check.runawayCpuMinutes'], String(runawayCpuMinutes));
      assert.equal(config.register.check.runawayCpuMinutes, 30);
    }
    assert.equal(parseConfig({ ...ROSTER, register: { check: { runawayCpuMinutes: 0 } } }).config.register.check.runawayCpuMinutes, 0);
  });

  it('drops bad priorities and keeps the defaults when none is left', () => {
    const { config, issues } = parseConfig({ ...ROSTER, register: { priorities: [{ id: 0, name: 'zero' }, { name: 'no id' }, 'x'] } });
    assert.deepEqual(paths(issues), [
      'register.priorities[0].id',
      'register.priorities[1].id',
      'register.priorities[2]',
      'register.priorities',
    ]);
    assert.equal(issues.at(-1)?.message, 'needs at least one priority');
    assert.deepEqual(config.register.priorities, DEFAULT_REGISTER.priorities);
  });

  it('refuses duplicate priority ids', () => {
    const { issues } = parseConfig({ ...ROSTER, register: { priorities: [{ id: 1, name: 'a' }, { id: 1, name: 'b' }] } });
    assert.deepEqual(issues, [{ path: 'register.priorities', message: 'uses a priority id more than once' }]);
  });

  it('names the version-1 key register.tiers in a current file, and reads the default priorities', () => {
    const { config, issues } = parseConfig({ ...ROSTER, configVersion: CONFIG_VERSION, register: { tiers: [{ id: 1, name: 'now' }] } });
    assert.deepEqual(issues, [{ path: 'register.tiers', message: 'was renamed: use register.priorities' }]);
    assert.deepEqual(config.register.priorities, DEFAULT_REGISTER.priorities);
  });

  it('names each version-4 deploy key in a current file with its new name, and reads none of them', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      configVersion: CONFIG_VERSION,
      delivery: {
        gateTimeoutSeconds: 45,
        stablePeriods: { assumedRollMinutes: 5 },
        repos: {
          api: { mainCheckout: 'C:/src/api', roll: { command: ['node', 'deploy.js'] } },
          web: { mainCheckout: 'C:/src/web', deploy: { gates: [{ name: 'flow', command: ['node', 'flow.js'] }], command: ['node', 'deploy.js'] } },
        },
      },
    });
    assert.deepEqual(issues, [
      { path: 'delivery.gateTimeoutSeconds', message: 'was renamed: use delivery.checkTimeoutSeconds' },
      { path: 'delivery.repos.api.roll', message: 'was renamed: use delivery.repos.api.deploy' },
      { path: 'delivery.repos.web.deploy.gates', message: 'was renamed: use delivery.repos.web.deploy.checks' },
      { path: 'delivery.stablePeriods.assumedRollMinutes', message: 'was renamed: use delivery.stablePeriods.assumedDeployMinutes' },
    ]);
    assert.equal(config.delivery.repos['api']?.deploy, undefined);
    assert.deepEqual(config.delivery.repos['web']?.deploy?.checks, []);
    assert.equal(config.delivery.checkTimeoutSeconds, DEFAULT_CHECK_TIMEOUT_SECONDS);
    assert.equal(config.delivery.stablePeriods.assumedDeployMinutes, DEFAULT_STABLE_PERIODS.assumedDeployMinutes);
  });

  it('names each version-5 delivery key in a current file with its new name, and reads none of them', () => {
    const { config, issues } = parseConfig({
      sessions: ['alpha', 'bravo'],
      roles: { lead: 'alpha', coordinatorOwner: 'bravo' },
      configVersion: CONFIG_VERSION,
      coordinator: { dir: 'data/old-deploys' },
      delivery: {
        schedule: { heavyCutoffUtc: '22:30' },
        heavy: { maxRunMinutes: 30 },
        claims: { maxMinutes: 60 },
        windows: { settleMinutes: 10 },
        repos: { api: { mainCheckout: 'C:/src/api', followMainCheckout: true } },
      },
    });
    assert.deepEqual(issues, [
      { path: 'roles.coordinatorOwner', message: 'was renamed: use roles.deliveryOwner' },
      { path: 'coordinator', message: 'was renamed: use delivery' },
      { path: 'delivery.heavy', message: 'was renamed: use delivery.queue' },
      { path: 'delivery.claims', message: 'was renamed: use delivery.freezes' },
      { path: 'delivery.windows', message: 'was renamed: use delivery.stablePeriods' },
      { path: 'delivery.schedule.heavyCutoffUtc', message: 'was renamed: use delivery.schedule.queueCutoffUtc' },
      { path: 'delivery.repos.api.followMainCheckout', message: 'was renamed: use delivery.repos.api.updateMainCheckout' },
    ]);
    assert.equal(config.roles.deliveryOwner, undefined);
    assert.equal(config.delivery.dir, undefined);
    assert.deepEqual(config.delivery.schedule, {});
    assert.deepEqual(config.delivery.queue, DEFAULT_QUEUE);
    assert.deepEqual(config.delivery.freezes, DEFAULT_FREEZES);
    assert.deepEqual(config.delivery.stablePeriods, DEFAULT_STABLE_PERIODS);
    assert.equal(config.delivery.repos['api']?.updateMainCheckout, false);
  });

  it('validates regular expressions and statuses', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      register: { goalPattern: '([', secretPatterns: ['ok-\\d+', '(('], requireNoteOn: ['dropped', 'paused'], requireFollowupsOn: ['dropped', 'open'] },
    });
    assert.deepEqual(paths(issues).sort(), ['register.goalPattern', 'register.requireFollowupsOn[1]', 'register.requireNoteOn[1]', 'register.secretPatterns[1]']);
    assert.equal(issues.find((issue) => issue.path === 'register.requireFollowupsOn[1]')?.message, 'expected one of verifying, done, dropped, got "open"');
    assert.deepEqual(config.register.requireFollowupsOn, ['dropped']);
    assert.equal(config.register.goalPattern, undefined);
    assert.deepEqual(config.register.secretPatterns, ['ok-\\d+']);
    assert.deepEqual(config.register.requireNoteOn, ['dropped']);
  });

  it('keeps a problem hint pattern, and reports a bad one and keeps the default', () => {
    const kept = parseConfig({ ...ROSTER, register: { review: { hintPattern: '\\boutage\\b' } } });
    assert.deepEqual(kept.issues, []);
    assert.equal(kept.config.register.review.hintPattern, '\\boutage\\b');
    const bad = parseConfig({ ...ROSTER, register: { review: { hintPattern: '(fix' } } });
    assert.deepEqual(paths(bad.issues), ['register.review.hintPattern']);
    assert.equal(bad.config.register.review.hintPattern, DEFAULT_REGISTER.review.hintPattern);
  });

  it('asks a problem review on verifying and done by default, refusing, with no critical owners', () => {
    const { config, issues } = parseConfig(ROSTER);
    assert.deepEqual(issues, []);
    assert.deepEqual(config.register.review, { ...DEFAULT_REGISTER.review, mode: 'refuse', requireOn: ['verifying', 'done'], criticalOwners: [] });
  });

  it("keeps a team's review mode, statuses and critical owners", () => {
    const { config, issues } = parseConfig({ ...ROSTER, register: { review: { mode: 'warn', requireOn: ['done'], criticalOwners: ['security', 'data'] } } });
    assert.deepEqual(issues, []);
    assert.equal(config.register.review.mode, 'warn');
    assert.deepEqual(config.register.review.requireOn, ['done']);
    assert.deepEqual(config.register.review.criticalOwners, ['security', 'data']);
  });

  it('reports a bad review mode, a status a review is never asked at and a bad session name, keeping the rest', () => {
    const { config, issues } = parseConfig({ ...ROSTER, register: { review: { mode: 'strict', requireOn: ['verifying', 'dropped'], criticalOwners: ['security', 'Data Team'] } } });
    assert.deepEqual(paths(issues).sort(), ['register.review.criticalOwners[1]', 'register.review.mode', 'register.review.requireOn[1]']);
    assert.equal(issues.find((issue) => issue.path === 'register.review.requireOn[1]')?.message, 'expected one of verifying, done, got "dropped"');
    assert.equal(config.register.review.mode, 'refuse');
    assert.deepEqual(config.register.review.requireOn, ['verifying']);
    assert.deepEqual(config.register.review.criticalOwners, ['security']);
  });

  it('reads register.autoArchive, on by default, and refuses a value that is not true or false', () => {
    assert.equal(parseConfig(ROSTER).config.register.autoArchive, true);
    const off = parseConfig({ ...ROSTER, register: { autoArchive: false } });
    assert.deepEqual([off.issues, off.config.register.autoArchive], [[], false]);
    const { config, issues } = parseConfig({ ...ROSTER, register: { autoArchive: 'no' } });
    assert.deepEqual(paths(issues), ['register.autoArchive']);
    assert.match(issues[0]?.message ?? '', /true or false/);
    assert.equal(config.register.autoArchive, true);
  });

  it('reads register.leaderDigest, off by default, and refuses a value that is not true or false', () => {
    assert.equal(parseConfig(ROSTER).config.register.leaderDigest, false);
    const on = parseConfig({ ...ROSTER, register: { leaderDigest: true } });
    assert.deepEqual([on.issues, on.config.register.leaderDigest], [[], true]);
    const { config, issues } = parseConfig({ ...ROSTER, register: { leaderDigest: 'yes' } });
    assert.deepEqual(paths(issues), ['register.leaderDigest']);
    assert.match(issues[0]?.message ?? '', /true or false/);
    assert.equal(config.register.leaderDigest, false);
  });

  it('reads requireDescription, on by default, and falls back to on for a value that is not true or false', () => {
    assert.equal(parseConfig(ROSTER).config.register.requireDescription, true);
    const off = parseConfig({ ...ROSTER, register: { requireDescription: false } });
    assert.deepEqual([off.issues, off.config.register.requireDescription], [[], false]);
    const { config, issues } = parseConfig({ ...ROSTER, register: { requireDescription: 'no' } });
    assert.deepEqual(paths(issues), ['register.requireDescription']);
    assert.match(issues[0]?.message ?? '', /true or false/);
    assert.equal(config.register.requireDescription, true);
  });

  it('reads raiseWaitedOn, on by default, and falls back to on for a value that is not true or false', () => {
    assert.equal(parseConfig(ROSTER).config.register.raiseWaitedOn, true);
    const off = parseConfig({ ...ROSTER, register: { raiseWaitedOn: false } });
    assert.deepEqual([off.issues, off.config.register.raiseWaitedOn], [[], false]);
    const { config, issues } = parseConfig({ ...ROSTER, register: { raiseWaitedOn: 'no' } });
    assert.deepEqual(paths(issues), ['register.raiseWaitedOn']);
    assert.match(issues[0]?.message ?? '', /true or false/);
    assert.equal(config.register.raiseWaitedOn, true);
  });

  it('reads the verify loop keys, and falls back to the default on a wrong one', () => {
    const set = parseConfig({ ...ROSTER, register: { requireProofOnVerifying: false, verifyGate: 'warn', maxVerifying: 0, maxReparks: 0 } });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(
      [set.config.register.requireProofOnVerifying, set.config.register.verifyGate, set.config.register.maxVerifying, set.config.register.maxReparks],
      [false, 'warn', 0, 0],
    );
    const { config, issues } = parseConfig({ ...ROSTER, register: { requireProofOnVerifying: 'yes', verifyGate: 'block', maxVerifying: 101, maxReparks: 21 } });
    assert.deepEqual(paths(issues).sort(), ['register.maxReparks', 'register.maxVerifying', 'register.requireProofOnVerifying', 'register.verifyGate']);
    assert.match(issues.find((issue) => issue.path === 'register.verifyGate')?.message ?? '', /refuse, warn/);
    assert.deepEqual(
      [config.register.requireProofOnVerifying, config.register.verifyGate, config.register.maxVerifying, config.register.maxReparks],
      [true, 'refuse', 5, 2],
    );
  });

  it('reads the goals mode, free when absent, and falls back to free on a wrong one', () => {
    assert.equal(parseConfig({ ...ROSTER }).config.register.goals, 'free');
    const set = parseConfig({ ...ROSTER, register: { goals: 'required' } });
    assert.deepEqual([set.issues, set.config.register.goals], [[], 'required']);
    const { config, issues } = parseConfig({ ...ROSTER, register: { goals: 'strict' } });
    assert.deepEqual(paths(issues), ['register.goals']);
    assert.match(issues[0]?.message ?? '', /free, checked, required/);
    assert.equal(config.register.goals, 'free');
  });

  it('falls back to the default count of self-made tasks past its limit', () => {
    const { config, issues } = parseConfig({ ...ROSTER, register: { check: { maxSelfMadePerDay: 201 } } });
    assert.deepEqual(paths(issues), ['register.check.maxSelfMadePerDay']);
    assert.equal(config.register.check.maxSelfMadePerDay, 10);
  });

  it('reads the commits rule, refusing a bad gate, trailer key, bound or pattern', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      commits: { maxLines: 10, maxFiles: 20, largeCommitTrailer: 'Large commit', testPatterns: ['^fixtures/', '(('], sourcePatterns: ['^lib/', '['], gate: 'block', stamp: 'no', coAuthor: 'never' },
    });
    assert.deepEqual(paths(issues).sort(), ['commits.coAuthor', 'commits.gate', 'commits.largeCommitTrailer', 'commits.maxLines', 'commits.sourcePatterns[1]', 'commits.stamp', 'commits.testPatterns[1]']);
    assert.deepEqual(config.commits, { ...DEFAULT_COMMITS, maxFiles: 20, testPatterns: ['^fixtures/'], sourcePatterns: ['^lib/'] });
    const refuse = parseConfig({ ...ROSTER, commits: { gate: 'refuse', largeCommitTrailer: 'Big-change' } }).config.commits;
    assert.deepEqual([refuse.gate, refuse.largeCommitTrailer], ['refuse', 'Big-change']);
    assert.equal(parseConfig(ROSTER).config.commits.stamp, true);
    assert.equal(parseConfig({ ...ROSTER, commits: { stamp: false } }).config.commits.stamp, false);
    assert.equal(parseConfig(ROSTER).config.commits.coAuthor, 'keep');
    assert.equal(parseConfig({ ...ROSTER, commits: { coAuthor: 'drop' } }).config.commits.coAuthor, 'drop');
  });

  it('reads what a normal push to a protected branch does, defaulting to ask and refusing another word', () => {
    assert.equal(parseConfig(ROSTER).config.pushGuard.pushToProtected, 'ask');
    for (const choice of ['ask', 'allow', 'lead', 'gated']) {
      const set = parseConfig({ ...ROSTER, pushGuard: { pushToProtected: choice } });
      assert.deepEqual(set.issues, []);
      assert.equal(set.config.pushGuard.pushToProtected, choice);
    }
    const bad = parseConfig({ ...ROSTER, pushGuard: { protectedBranches: ['release'], pushToProtected: 'always' } });
    assert.deepEqual(paths(bad.issues), ['pushGuard.pushToProtected']);
    assert.match(bad.issues[0]?.message ?? '', /ask, allow, lead, gated/);
    assert.deepEqual(bad.config.pushGuard, {
      protectedBranches: ['release'],
      pushToProtected: 'ask',
      reviewPaths: [],
      lowRiskPaths: DEFAULT_LOW_RISK_PATHS,
      sensitivePaths: DEFAULT_SENSITIVE_PATHS,
    });
  });

  it('reads the review paths, defaulting mode and class and leaving out an entry with no glob', () => {
    assert.deepEqual(parseConfig(ROSTER).config.pushGuard.reviewPaths, []);
    const { config, issues } = parseConfig({
      ...ROSTER,
      pushGuard: {
        reviewPaths: [
          { glob: 'k8s/**', mode: 'check', class: 'leader' },
          { glob: 'src/auth/**' },
          { glob: 'Makefile', mode: 'sometimes', class: 'owner' },
          { mode: 'check' },
          { glob: '' },
          { glob: 'g'.repeat(201) },
          { glob: 'two\nlines' },
          'Makefile',
        ],
      },
    });
    assert.deepEqual(paths(issues), [
      'pushGuard.reviewPaths[2].mode',
      'pushGuard.reviewPaths[2].class',
      'pushGuard.reviewPaths[3].glob',
      'pushGuard.reviewPaths[4].glob',
      'pushGuard.reviewPaths[5].glob',
      'pushGuard.reviewPaths[6].glob',
      'pushGuard.reviewPaths[7]',
    ]);
    assert.match(issues[0]?.message ?? '', /always, check/);
    assert.match(issues[1]?.message ?? '', /security, leader/);
    assert.equal(issues[2]?.message, 'is required');
    assert.deepEqual(config.pushGuard.reviewPaths, [
      { glob: 'k8s/**', mode: 'check', class: 'leader' },
      { glob: 'src/auth/**', mode: 'always', class: 'security' },
      { glob: 'Makefile', mode: 'always', class: 'security' },
    ]);
    const many = parseConfig({ ...ROSTER, pushGuard: { reviewPaths: Array.from({ length: 129 }, (_, index) => ({ glob: `dir-${index}/**` })) } });
    assert.deepEqual(paths(many.issues), ['pushGuard.reviewPaths']);
    assert.deepEqual(many.config.pushGuard.reviewPaths, []);
  });

  it('reads what an ad-hoc package run does, defaulting to deny and refusing another word', () => {
    assert.equal(parseConfig(ROSTER).config.packageGuard.adHocRunners, 'deny');
    for (const choice of ['deny', 'ask', 'allow']) {
      const set = parseConfig({ ...ROSTER, packageGuard: { adHocRunners: choice } });
      assert.deepEqual(set.issues, []);
      assert.equal(set.config.packageGuard.adHocRunners, choice);
    }
    const bad = parseConfig({ ...ROSTER, packageGuard: { adHocRunners: 'never' } });
    assert.deepEqual(paths(bad.issues), ['packageGuard.adHocRunners']);
    assert.match(bad.issues[0]?.message ?? '', /deny, ask, allow/);
    assert.equal(bad.config.packageGuard.adHocRunners, 'deny');
  });

  it('reads what an unvetted install does and the cooldown, defaulting to deny and 14 days', () => {
    assert.deepEqual(parseConfig(ROSTER).config.packageGuard, { adHocRunners: 'deny', installs: 'deny', cooldownDays: 14 });
    for (const choice of ['deny', 'ask', 'allow']) {
      const set = parseConfig({ ...ROSTER, packageGuard: { installs: choice, cooldownDays: 0 } });
      assert.deepEqual(set.issues, []);
      assert.deepEqual(set.config.packageGuard, { adHocRunners: 'deny', installs: choice, cooldownDays: 0 });
    }
    const bad = parseConfig({ ...ROSTER, packageGuard: { installs: 'never', cooldownDays: 400 } });
    assert.deepEqual(paths(bad.issues), ['packageGuard.installs', 'packageGuard.cooldownDays']);
    assert.match(bad.issues[0]?.message ?? '', /deny, ask, allow/);
    assert.deepEqual(bad.config.packageGuard, { adHocRunners: 'deny', installs: 'deny', cooldownDays: 14 });
  });

  it('reads the license changes and the packages taken with a reason, none by default (T7894)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.licenses, { allow: [], packages: {} });
    const licenses = {
      allow: ['MPL-2.0', '!CC-BY-3.0', 'LGPL-2.1+', 'Apache-2.0 WITH LLVM-exception', 'LicenseRef-Acme'],
      packages: { 'left-pad@1.3.0': 'its LICENSE file is MIT', '@acme/JSONKit@2.0.0-rc.1': 'our own' },
    };
    const set = parseConfig({ ...ROSTER, licenses });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.licenses, licenses);
  });

  it('leaves out a license entry that names no license, an inexact package and a reason of no text (T7894)', () => {
    const bad = parseConfig({
      ...ROSTER,
      licenses: {
        allow: ['MIT OR GPL-3.0-only', 'UNLICENSED', '!unlicensed', '!', 'MPL-2.0'],
        packages: { 'left-pad': 'why', 'left-pad@^1.3.0': 'why', 'left-pad@latest': 'why', 'a@1.0.0': ' ', 'b@1.0.0': 'one\ntwo', 'c@1.0.0': 'x'.repeat(201), 'd@1.0.0': 'why' },
      },
    });
    assert.deepEqual(paths(bad.issues), [
      'licenses.allow[0]',
      'licenses.allow[1]',
      'licenses.allow[2]',
      'licenses.allow[3]',
      'licenses.packages.left-pad',
      'licenses.packages.left-pad@^1.3.0',
      'licenses.packages.left-pad@latest',
      'licenses.packages.a@1.0.0',
      'licenses.packages.b@1.0.0',
      'licenses.packages.c@1.0.0',
    ]);
    assert.match(bad.issues[1]?.message ?? '', /Unlicense\)/);
    assert.deepEqual(bad.config.licenses, { allow: ['MPL-2.0'], packages: { 'd@1.0.0': 'why' } });
  });

  it('takes no package at all past the most licenses.packages holds (T7894)', () => {
    const many = Object.fromEntries(Array.from({ length: LICENSE_LIMITS.maxPackages + 1 }, (_, index) => [`p${index}@1.0.0`, 'why']));
    const over = parseConfig({ ...ROSTER, licenses: { packages: many } });
    assert.deepEqual(paths(over.issues), ['licenses.packages']);
    assert.deepEqual(over.config.licenses.packages, {});
    delete many['p0@1.0.0'];
    assert.deepEqual(parseConfig({ ...ROSTER, licenses: { packages: many } }).config.licenses.packages, many);
  });

  it('reads what a git command that skips the hooks does, defaulting to deny and refusing another word', () => {
    assert.equal(parseConfig(ROSTER).config.commitGuard.skipHooks, 'deny');
    for (const choice of ['deny', 'ask', 'allow']) {
      const set = parseConfig({ ...ROSTER, commitGuard: { skipHooks: choice } });
      assert.deepEqual(set.issues, []);
      assert.equal(set.config.commitGuard.skipHooks, choice);
    }
    const bad = parseConfig({ ...ROSTER, commitGuard: { skipHooks: 'never' } });
    assert.deepEqual(paths(bad.issues), ['commitGuard.skipHooks']);
    assert.match(bad.issues[0]?.message ?? '', /deny, ask, allow/);
    assert.equal(bad.config.commitGuard.skipHooks, 'deny');
  });

  it('reads what happens to a prompt Claude Code raises, defaulting to refuse (T3356) and refusing another word', () => {
    assert.equal(parseConfig(ROSTER).config.prompts.hookAsks, 'refuse');
    for (const choice of ['ask', 'refuse']) {
      const set = parseConfig({ ...ROSTER, prompts: { hookAsks: choice } });
      assert.deepEqual(set.issues, []);
      assert.equal(set.config.prompts.hookAsks, choice);
    }
    const bad = parseConfig({ ...ROSTER, prompts: { hookAsks: 'deny' } });
    assert.deepEqual(paths(bad.issues), ['prompts.hookAsks']);
    assert.match(bad.issues[0]?.message ?? '', /ask, refuse/);
    assert.equal(bad.config.prompts.hookAsks, 'refuse');
  });

  it('reads whether a sanctioned route runs before any permission check, defaulting to on and refusing another word', () => {
    assert.equal(parseConfig(ROSTER).config.prompts.routeAllow, 'on');
    for (const choice of ['on', 'off']) {
      const set = parseConfig({ ...ROSTER, prompts: { routeAllow: choice } });
      assert.deepEqual(set.issues, []);
      assert.equal(set.config.prompts.routeAllow, choice);
    }
    const bad = parseConfig({ ...ROSTER, prompts: { hookAsks: 'refuse', routeAllow: true } });
    assert.deepEqual(paths(bad.issues), ['prompts.routeAllow']);
    assert.deepEqual(bad.config.prompts, { hookAsks: 'refuse', routeAllow: 'on', serviceRoleDailyCap: 10, refusalTriage: 'on' });
  });

  it('reads how many calls a service role lets run in 24 hours, defaulting to 10 and refusing one out of bounds', () => {
    assert.equal(parseConfig(ROSTER).config.prompts.serviceRoleDailyCap, 10);
    for (const cap of [0, 3, 200]) {
      const set = parseConfig({ ...ROSTER, prompts: { serviceRoleDailyCap: cap } });
      assert.deepEqual(set.issues, []);
      assert.equal(set.config.prompts.serviceRoleDailyCap, cap);
    }
    for (const bad of [-1, 201, 2.5, '10']) {
      const read = parseConfig({ ...ROSTER, prompts: { serviceRoleDailyCap: bad } });
      assert.deepEqual(paths(read.issues), ['prompts.serviceRoleDailyCap'], String(bad));
      assert.equal(read.config.prompts.serviceRoleDailyCap, 10);
    }
  });

  it('reads whether each hook refusal goes to the security reviewer, defaulting to on and refusing another word', () => {
    assert.equal(parseConfig(ROSTER).config.prompts.refusalTriage, 'on');
    for (const choice of ['on', 'off']) {
      const set = parseConfig({ ...ROSTER, prompts: { refusalTriage: choice } });
      assert.deepEqual(set.issues, []);
      assert.equal(set.config.prompts.refusalTriage, choice);
    }
    const bad = parseConfig({ ...ROSTER, prompts: { hookAsks: 'refuse', refusalTriage: 'reviewer' } });
    assert.deepEqual(paths(bad.issues), ['prompts.refusalTriage']);
    assert.deepEqual(bad.config.prompts, { hookAsks: 'refuse', routeAllow: 'on', serviceRoleDailyCap: 10, refusalTriage: 'on' });
  });

  it('reads the db-write guard, asking by default with no program, client or script of the team', () => {
    assert.deepEqual(parseConfig(ROSTER).config.dbWriteGuard, { writes: 'ask', entrypoints: [], programs: [], nodeClients: [], clientReceivers: [] });
    const own = {
      entrypoints: [{ path: 'scripts/backfill.ts', applyFlags: ['--apply', '-y'] }],
      programs: [
        { name: 'docsh', reads: 'document-shell' },
        { name: 'kvcli', reads: 'key-value-cli' },
        { name: 'pgx', reads: 'sql-command' },
        { name: 'my-sql.exe', reads: 'sql-execute' },
        { name: 'lite3', reads: 'sql-database-file' },
      ],
      nodeClients: [
        { module: 'docstore', vocabulary: 'document' },
        { module: '@scope/kvstore', vocabulary: 'key-value' },
      ],
      clientReceivers: ['cache', '$kv'],
    };
    for (const writes of ['deny', 'ask', 'allow']) {
      const set = parseConfig({ ...ROSTER, dbWriteGuard: { ...own, writes } });
      assert.deepEqual(set.issues, []);
      assert.deepEqual(set.config.dbWriteGuard, { ...own, writes });
    }
  });

  it('drops each broken db-write guard entry with its issue and keeps the rest', () => {
    const kept = { path: 'scripts/backfill.ts', applyFlags: ['--apply'] };
    const program = { name: 'docsh', reads: 'document-shell' };
    const client = { module: 'docstore', vocabulary: 'document' };
    const bad = parseConfig({
      ...ROSTER,
      dbWriteGuard: {
        writes: 'never',
        entrypoints: [kept, { path: 'scripts/fix.ts' }, { path: 'scripts/trim.ts', applyFlags: [] }, { path: 'scripts/move.ts', applyFlags: ['apply'] }, 'scripts/raw.ts'],
        programs: [program, { name: 'bin/docsh', reads: 'document-shell' }, { name: 'kvcli', reads: 'key-value' }, { reads: 'sql-command' }],
        nodeClients: [client, { module: 'Docstore', vocabulary: 'document' }, { module: 'kvstore', vocabulary: 'kv' }],
        clientReceivers: ['cache', 'a.b', 'x'.repeat(41)],
      },
    });
    assert.deepEqual(paths(bad.issues), [
      'dbWriteGuard.writes',
      'dbWriteGuard.entrypoints[1].applyFlags',
      'dbWriteGuard.entrypoints[2].applyFlags',
      'dbWriteGuard.entrypoints[3].applyFlags[0]',
      'dbWriteGuard.entrypoints[4]',
      'dbWriteGuard.programs[1].name',
      'dbWriteGuard.programs[2].reads',
      'dbWriteGuard.programs[3].name',
      'dbWriteGuard.nodeClients[1].module',
      'dbWriteGuard.nodeClients[2].vocabulary',
      'dbWriteGuard.clientReceivers[1]',
      'dbWriteGuard.clientReceivers[2]',
    ]);
    assert.match(bad.issues[0]?.message ?? '', /deny, ask, allow/);
    assert.deepEqual(bad.config.dbWriteGuard, { writes: 'ask', entrypoints: [kept], programs: [program], nodeClients: [client], clientReceivers: ['cache'] });
  });

  it('reads the secret guard, refusing with the default secrets alone and redacting unless the team says otherwise', () => {
    const none = { secretReads: 'deny', writes: 'deny', paths: [], envNames: [], commands: [], redact: true, fixtureSkip: true };
    assert.deepEqual(parseConfig(ROSTER).config.secretGuard, none);
    const own = {
      secretReads: 'ask',
      writes: 'allow',
      paths: ['k8s/secrets/*.yaml', '!**/fixtures/*.pem'],
      envNames: ['^STRIPE_', '!^GIT_AUTHOR'],
      commands: ['^vault\\s+read\\s', '!--minify'],
      redact: false,
      fixtureSkip: false,
    };
    const set = parseConfig({ ...ROSTER, secretGuard: own });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.secretGuard, own);
    const bad = parseConfig({ ...ROSTER, secretGuard: { secretReads: 'never', writes: 'off', paths: ['!'], envNames: ['(', '!'], commands: ['!', '[', 'x'.repeat(201)], redact: 'off', fixtureSkip: 'no' } });
    assert.deepEqual(paths(bad.issues), [
      'secretGuard.secretReads',
      'secretGuard.writes',
      'secretGuard.paths[0]',
      'secretGuard.envNames[0]',
      'secretGuard.envNames[1]',
      'secretGuard.commands[0]',
      'secretGuard.commands[1]',
      'secretGuard.commands[2]',
      'secretGuard.redact',
      'secretGuard.fixtureSkip',
    ]);
    assert.match(bad.issues.find(({ path }) => path === 'secretGuard.commands[0]')?.message ?? '', /leading ! to let a command print/);
    assert.deepEqual(bad.config.secretGuard, none);
  });

  it('reads the public-text check, off with no words until the team sets it (#3599)', () => {
    const none = { enabled: false, words: [], allow: [] };
    assert.deepEqual(parseConfig(ROSTER).config.publicText, none);
    const own = { enabled: true, words: ['bluefin', 'north wing'], allow: ['Bluefin Docs'] };
    const set = parseConfig({ ...ROSTER, publicText: own });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.publicText, own);
    const bad = parseConfig({ ...ROSTER, publicText: { enabled: 'yes', words: ['  ', 'x'.repeat(121)], allow: ['-'] } });
    assert.deepEqual(paths(bad.issues), ['publicText.enabled', 'publicText.words[0]', 'publicText.words[1]', 'publicText.allow[0]']);
    assert.match(bad.issues.find(({ path }) => path === 'publicText.allow[0]')?.message ?? '', /letter or digit/);
    assert.deepEqual(bad.config.publicText, none);
  });

  it('reads the read-only shell hook, off and trusting no prefix by default', () => {
    assert.deepEqual(parseConfig(ROSTER).config.readonlyShell, { enabled: false, allowPrefixes: [] });
    const allowPrefixes = ['npx tsc --noEmit', 'npx jest', '@scope/tool run', 'node --test=x'];
    const set = parseConfig({ ...ROSTER, readonlyShell: { enabled: true, allowPrefixes } });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.readonlyShell, { enabled: true, allowPrefixes });
  });

  it('drops a read-only shell prefix no command as written could match, and refuses too many', () => {
    const written = ['FOO=1 npx jest', '-rf', 'npx  jest', 'npx jest ', 'npx "jest"', 'npx jest; rm x', `npx ${'x'.repeat(120)}`, 'npx jest'];
    const bad = parseConfig({ ...ROSTER, readonlyShell: { enabled: 'yes', allowPrefixes: written } });
    assert.deepEqual(paths(bad.issues), ['readonlyShell.enabled', ...written.slice(0, -1).map((_, index) => `readonlyShell.allowPrefixes[${index}]`)]);
    assert.match(bad.issues[1]?.message ?? '', /one space apart/);
    assert.match(bad.issues[7]?.message ?? '', /at most 120 characters/);
    assert.deepEqual(bad.config.readonlyShell, { enabled: false, allowPrefixes: ['npx jest'] });
    const many = parseConfig({ ...ROSTER, readonlyShell: { allowPrefixes: Array.from({ length: 17 }, (_, index) => `tool${index}`) } });
    assert.deepEqual(paths(many.issues), ['readonlyShell.allowPrefixes']);
    assert.deepEqual(many.config.readonlyShell.allowPrefixes, []);
  });

  it("keeps security's read-only allow rules by default, and a team's own list instead when set", () => {
    const seeded = parseConfig(ROSTER).config.permissions.keepAllow;
    assert.deepEqual(seeded, DEFAULT_PERMISSIONS.keepAllow);
    assert.ok(seeded.includes('Bash(kubectl get *)') && seeded.includes('PowerShell(Get-Date *)') && seeded.includes('WebSearch'));
    const keepAllow = ['Bash(kubectl get *)', 'Bash(git log:*)', 'Bash(MSYS_NO_PATHCONV=1 kubectl logs *)', 'WebSearch', 'mcp__docs__read'];
    const set = parseConfig({ ...ROSTER, permissions: { keepAllow } });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.permissions, { keepAllow });
  });

  it('drops a kept allow rule with a * before its end, a path, a URL or a parenthesis, and refuses too many', () => {
    const written = ['Bash(*)', 'Bash(rg * --files)', 'Read(//c/Users/me/**)', 'Bash(curl https://x)', 'Bash(dir C:\\x)', 'Bash((x))', 'Bash(a\nb)', 'Bash', 'Bash(git log *)'];
    const bad = parseConfig({ ...ROSTER, permissions: { keepAllow: written } });
    assert.deepEqual(paths(bad.issues), written.slice(0, 7).map((_, index) => `permissions.keepAllow[${index}]`));
    assert.match(bad.issues[0]?.message ?? '', /no other \*, path, URL or parenthesis/);
    assert.deepEqual(bad.config.permissions.keepAllow, ['Bash', 'Bash(git log *)']);
    const many = parseConfig({ ...ROSTER, permissions: { keepAllow: Array.from({ length: 65 }, (_, index) => `Bash(tool${index})`) } });
    assert.deepEqual(paths(many.issues), ['permissions.keepAllow']);
    assert.deepEqual(many.config.permissions.keepAllow, DEFAULT_PERMISSIONS.keepAllow);
  });

  it('bounds the lists and texts the rule pack prints', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      ownerGates: ['money', 'two\nlines', 'g'.repeat(61)],
      register: { requireNoteOn: ['open', 'in-progress', 'waiting', 'done', 'dropped', 'done'] },
      skills: { forbidFrontmatter: ['allowed-tools', 'not a key', 'k'.repeat(33)] },
      pushGuard: { protectedBranches: Array.from({ length: 9 }, (_, index) => `release-${index}`) },
    });
    assert.deepEqual(paths(issues).sort(), [
      'ownerGates[1]',
      'ownerGates[2]',
      'pushGuard.protectedBranches',
      'register.requireNoteOn',
      'skills.forbidFrontmatter[1]',
      'skills.forbidFrontmatter[2]',
    ]);
    const message = (path: string) => issues.find((issue) => issue.path === path)?.message;
    assert.equal(message('ownerGates[1]'), 'expected a single line (got "two\\nlines")');
    assert.match(message('ownerGates[2]') ?? '', /^expected at most 60 characters/);
    assert.match(message('pushGuard.protectedBranches') ?? '', /^expected a list of at most 8 items/);
    assert.match(message('skills.forbidFrontmatter[1]') ?? '', /^expected a frontmatter key/);
    assert.deepEqual(config.ownerGates, ['money']);
    assert.deepEqual(config.register.requireNoteOn, DEFAULT_REGISTER.requireNoteOn);
    assert.deepEqual(config.skills.forbidFrontmatter, ['allowed-tools']);
    assert.deepEqual(config.pushGuard.protectedBranches, ['main', 'master']);
  });

  it('gates permissions cards on the security verdict by default, and none when ownerGates lacks permissions', () => {
    const plain = parseConfig(ROSTER);
    assert.deepEqual(plain.config.securityGates, ['permissions']);
    const renamed = parseConfig({ ...ROSTER, ownerGates: ['money', 'hiring'] });
    assert.deepEqual(renamed.issues, []);
    assert.deepEqual(renamed.config.securityGates, []);
  });

  it('spells each security gate as ownerGates does, and drops one that is no owner gate', () => {
    const { config, issues } = parseConfig({ ...ROSTER, ownerGates: ['Money', 'Permissions'], securityGates: [' permissions ', 'MONEY', 'hiring'] });
    assert.deepEqual(config.securityGates, ['Permissions', 'Money']);
    assert.deepEqual(paths(issues), ['securityGates[2]']);
    assert.equal(issues[0]?.message, '"hiring" is not one of ownerGates');
  });

  it('refuses more than 8 security gates, keeping the default', () => {
    const gates = Array.from({ length: 9 }, (_, index) => `gate ${index}`);
    const { config, issues } = parseConfig({ ...ROSTER, ownerGates: [...gates.slice(0, 7), 'permissions'], securityGates: gates });
    assert.deepEqual(paths(issues), ['securityGates']);
    assert.match(issues[0]?.message ?? '', /^expected a list of at most 8 items/);
    assert.deepEqual(config.securityGates, ['permissions']);
  });

  it('runs the team on Claude Code alone when hosts is absent', () => {
    const { config, issues } = parseConfig(ROSTER);
    assert.deepEqual(issues, []);
    assert.deepEqual(config.hosts, ['claude-code']);
  });

  it('takes a list of shipped host ids', () => {
    const { config, issues } = parseConfig({ ...ROSTER, hosts: ['claude-code'] });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.hosts, ['claude-code']);
  });

  it('drops an unknown host id and a repeated one, each with its issue', () => {
    const { config, issues } = parseConfig({ ...ROSTER, hosts: ['claude-code', 'no-such-host', 'claude-code', ''] });
    assert.deepEqual(paths(issues), ['hosts[1]', 'hosts[2]', 'hosts[3]']);
    assert.match(issues[0]?.message ?? '', /^expected one of claude-code/);
    assert.equal(issues[1]?.message, '"claude-code" is listed twice');
    assert.deepEqual(config.hosts, ['claude-code']);
  });

  it('refuses an empty hosts list, or one with no shipped id, keeping the default', () => {
    const empty = parseConfig({ ...ROSTER, hosts: [] });
    assert.deepEqual(paths(empty.issues), ['hosts']);
    assert.equal(empty.issues[0]?.message, 'expected at least one host');
    assert.deepEqual(empty.config.hosts, ['claude-code']);
    const unknown = parseConfig({ ...ROSTER, hosts: ['no-such-host'] });
    assert.deepEqual(paths(unknown.issues), ['hosts[0]', 'hosts']);
    assert.deepEqual(unknown.config.hosts, ['claude-code']);
    const notList = parseConfig({ ...ROSTER, hosts: 'claude-code' });
    assert.deepEqual(paths(notList.issues), ['hosts']);
    assert.deepEqual(notList.config.hosts, ['claude-code']);
  });

  it('reads the recorded rule conflicts, dropping each bad one with its issue', () => {
    assert.deepEqual(parseConfig(ROSTER).config.ruleConflicts, []);
    const kept = { file: '~/CLAUDE.md', text: 'Commit straight to main.', rule: 'worktrees', wins: 'local' };
    const { config, issues } = parseConfig({
      ...ROSTER,
      ruleConflicts: [
        kept,
        { ...kept, wins: 'teamrig', reason: 'kept for the old docs' },
        { ...kept, rule: 'everything' },
        { ...kept, wins: 'both' },
        { file: '~/CLAUDE.md', rule: 'push', wins: 'local' },
        { ...kept, text: 'two\nlines' },
        { ...kept, text: 't'.repeat(301) },
        { ...kept, reason: 'r'.repeat(201) },
        'not an object',
      ],
    });
    assert.deepEqual(paths(issues), [
      'ruleConflicts[2].rule',
      'ruleConflicts[3].wins',
      'ruleConflicts[4].text',
      'ruleConflicts[5].text',
      'ruleConflicts[6].text',
      'ruleConflicts[7].reason',
      'ruleConflicts[8]',
    ]);
    assert.match(issues[0]?.message ?? '', /^expected one of roles, own-change/);
    assert.equal(issues[2]?.message, 'is required');
    assert.deepEqual(config.ruleConflicts, [kept, { ...kept, wins: 'teamrig', reason: 'kept for the old docs' }]);
    const many = parseConfig({ ...ROSTER, ruleConflicts: Array.from({ length: 41 }, () => kept) });
    assert.deepEqual(paths(many.issues), ['ruleConflicts']);
    assert.deepEqual(many.config.ruleConflicts, []);
  });

  it('reads the refresh settings, defaulting each and refusing a bad threshold or folder', () => {
    assert.deepEqual(parseConfig(ROSTER).config.refresh, DEFAULT_REFRESH);
    const chosen = {
      enabled: false,
      contextTokens: 150_000,
      everyTasks: 0,
      everyTasksMinTokens: 60_000,
      tabTitle: false,
      autoRestart: false,
      restartDelaySeconds: 30,
      holdAfterActivityMinutes: 0,
      countdownSeconds: 0,
      helperHoldMaxMinutes: 0,
      helperHoldAction: 'clear',
      compactCeilingTokens: 0,
      handoverMaxBytes: 0,
      handoverWarnBytes: 0,
      endCommand: ['node', 'end.cjs', 'end'],
      sessionContextTokens: { alpha: 500_000 },
      handoverDir: 'notes',
    };
    const set = parseConfig({ ...ROSTER, refresh: chosen });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.refresh, chosen);
    const bad = parseConfig({
      ...ROSTER,
      refresh: {
        enabled: 'yes',
        contextTokens: 9_999,
        everyTasks: 101,
        everyTasksMinTokens: 9_999,
        tabTitle: 1,
        autoRestart: 'on',
        restartDelaySeconds: 4,
        holdAfterActivityMinutes: 61,
        countdownSeconds: -1,
        helperHoldMaxMinutes: -1,
        helperHoldAction: 'end',
        compactCeilingTokens: -1,
        handoverMaxBytes: -1,
        handoverWarnBytes: -1,
        endCommand: 'node end.cjs',
        handoverDir: ' ',
      },
    });
    assert.deepEqual(paths(bad.issues).sort(), [
      'refresh.autoRestart',
      'refresh.compactCeilingTokens',
      'refresh.contextTokens',
      'refresh.countdownSeconds',
      'refresh.enabled',
      'refresh.endCommand',
      'refresh.everyTasks',
      'refresh.everyTasksMinTokens',
      'refresh.handoverDir',
      'refresh.handoverMaxBytes',
      'refresh.handoverWarnBytes',
      'refresh.helperHoldAction',
      'refresh.helperHoldMaxMinutes',
      'refresh.holdAfterActivityMinutes',
      'refresh.restartDelaySeconds',
      'refresh.tabTitle',
    ]);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, refresh: { restartDelaySeconds: 601 } }).issues), ['refresh.restartDelaySeconds']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, refresh: { countdownSeconds: 121 } }).issues), ['refresh.countdownSeconds']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, refresh: { endCommand: ['node', ''] } }).issues), ['refresh.endCommand[1]']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, refresh: { everyTasks: -1 } }).issues), ['refresh.everyTasks']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, refresh: { handoverMaxBytes: 1_000_001 } }).issues), ['refresh.handoverMaxBytes']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, refresh: { handoverWarnBytes: 1_000_001 } }).issues), ['refresh.handoverWarnBytes']);
    assert.deepEqual(bad.config.refresh, DEFAULT_REFRESH);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, refresh: { contextTokens: 10_000_001 } }).issues), ['refresh.contextTokens']);
  });

  it('caps a hold by helpers at 2 hours and asks by default, up to a day, and names the actions it takes', () => {
    const { helperHoldMaxMinutes, helperHoldAction } = parseConfig(ROSTER).config.refresh;
    assert.deepEqual([helperHoldMaxMinutes, helperHoldAction], [120, 'ask']);
    assert.deepEqual(parseConfig({ ...ROSTER, refresh: { helperHoldMaxMinutes: 1440 } }).issues, []);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, refresh: { helperHoldMaxMinutes: 1441 } }).issues), ['refresh.helperHoldMaxMinutes']);
    assert.match(parseConfig({ ...ROSTER, refresh: { helperHoldAction: 'end' } }).issues[0]?.message ?? '', /ask, clear/);
  });

  it('reads the hiring settings, defaulting each and refusing a bad policy or scale-out measure', () => {
    assert.deepEqual(parseConfig(ROSTER).config.hiring, DEFAULT_HIRING);
    const scaleOut = { windowDays: 5, minDone: 2, topPriorities: 1 };
    const chosen = { policy: 'lead', reviewDays: 14, resumeMaxTokens: 120_000, resumeMaxIdleDays: 3, scaleOut };
    const set = parseConfig({ ...ROSTER, hiring: chosen });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.hiring, chosen);
    const badScaleOut = { windowDays: 9, minDone: 0, topPriorities: 11 };
    const bad = parseConfig({
      ...ROSTER,
      hiring: { policy: 'auto', reviewDays: 91, resumeMaxTokens: 9_999, resumeMaxIdleDays: 91, scaleOut: badScaleOut },
    });
    assert.deepEqual(paths(bad.issues).sort(), [
      'hiring.policy',
      'hiring.resumeMaxIdleDays',
      'hiring.resumeMaxTokens',
      'hiring.reviewDays',
      'hiring.scaleOut.minDone',
      'hiring.scaleOut.topPriorities',
      'hiring.scaleOut.windowDays',
    ]);
    assert.deepEqual(bad.config.hiring, DEFAULT_HIRING);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, hiring: { scaleOut: 7 } }).issues), ['hiring.scaleOut']);
  });

  it('reads the burst settings, defaulting each and refusing a bad policy or cap', () => {
    assert.deepEqual(parseConfig(ROSTER).config.burst, DEFAULT_BURST);
    const chosen = { policy: 'lead', surplusHours: 24, minSparePct: 2.5, maxHelpers: 0, maxHires: 1 };
    const set = parseConfig({ ...ROSTER, burst: chosen });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.burst, chosen);
    const bad = parseConfig({ ...ROSTER, burst: { policy: 'automatic', surplusHours: 168, minSparePct: 0, maxHelpers: 21, maxHires: -1 } });
    assert.deepEqual(paths(bad.issues).sort(), ['burst.maxHelpers', 'burst.maxHires', 'burst.minSparePct', 'burst.policy', 'burst.surplusHours']);
    assert.deepEqual(bad.config.burst, DEFAULT_BURST);
  });

  it('reads rush.pokeAfterMinutes, 5 by default, and refuses one under a minute or past two hours', () => {
    assert.deepEqual(parseConfig(ROSTER).config.rush, DEFAULT_RUSH);
    assert.equal(DEFAULT_RUSH.pokeAfterMinutes, 5);
    const set = parseConfig({ ...ROSTER, rush: { pokeAfterMinutes: 12 } });
    assert.deepEqual(set.issues, []);
    assert.equal(set.config.rush.pokeAfterMinutes, 12);
    for (const pokeAfterMinutes of [0, 121, 'soon']) {
      const bad = parseConfig({ ...ROSTER, rush: { pokeAfterMinutes } });
      assert.deepEqual(paths(bad.issues), ['rush.pokeAfterMinutes'], String(pokeAfterMinutes));
      assert.deepEqual(bad.config.rush, DEFAULT_RUSH);
    }
  });

  it('reads replies.targetHours per kind of thread, the design table by default, and refuses one under an hour or past 30 days', () => {
    assert.deepEqual(parseConfig(ROSTER).config.replies, DEFAULT_REPLIES);
    assert.deepEqual(DEFAULT_REPLIES.targetHours, { security: 4, bug: 24, pull: 24, comment: 24, feature: 72 });
    const set = parseConfig({ ...ROSTER, replies: { targetHours: { bug: 8, feature: 168 } } });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.replies.targetHours, { security: 4, bug: 8, pull: 24, comment: 24, feature: 168 });
    for (const bug of [0, 721, 'soon']) {
      const bad = parseConfig({ ...ROSTER, replies: { targetHours: { bug } } });
      assert.deepEqual(paths(bad.issues), ['replies.targetHours.bug'], String(bug));
      assert.deepEqual(bad.config.replies, DEFAULT_REPLIES);
    }
  });

  it('reads the active contributor clock: 6 h within 30 days by default, logins in lowercase, and refuses each bad value (T5798)', () => {
    assert.deepEqual(
      { activeTargetHours: DEFAULT_REPLIES.activeTargetHours, activeDays: DEFAULT_REPLIES.activeDays, contributors: DEFAULT_REPLIES.contributors },
      { activeTargetHours: 6, activeDays: 30, contributors: [] },
    );
    const set = parseConfig({ ...ROSTER, replies: { activeTargetHours: 24, activeDays: 90, contributors: ['Ada', 'qm:5b10-ac8d'] } });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.replies, { ...DEFAULT_REPLIES, activeTargetHours: 24, activeDays: 90, contributors: ['ada', 'qm:5b10-ac8d'] });
    const cases: readonly [string, unknown, string][] = [
      ['activeTargetHours', 0, 'replies.activeTargetHours'],
      ['activeTargetHours', 721, 'replies.activeTargetHours'],
      ['activeDays', 0, 'replies.activeDays'],
      ['activeDays', 366, 'replies.activeDays'],
      ['activeDays', 'month', 'replies.activeDays'],
      ['contributors', 'ada', 'replies.contributors'],
      ['contributors', ['two words'], 'replies.contributors[0]'],
      ['contributors', [''], 'replies.contributors[0]'],
      ['contributors', ['x'.repeat(129)], 'replies.contributors[0]'],
      ['contributors', Array.from({ length: 101 }, (_, index) => `user${index}`), 'replies.contributors'],
    ];
    for (const [key, value, path] of cases) {
      const bad = parseConfig({ ...ROSTER, replies: { [key]: value } });
      assert.deepEqual(paths(bad.issues), [path], `${key}: ${JSON.stringify(value).slice(0, 40)}`);
    }
    const twice = parseConfig({ ...ROSTER, replies: { contributors: ['Ada', 'ada'] } });
    assert.deepEqual(paths(twice.issues), ['replies.contributors']);
    assert.deepEqual(twice.config.replies.contributors, ['ada']);
  });

  it('flags the fixed hiring daily budgets this format no longer reads, instead of ignoring them', () => {
    const { config, issues } = parseConfig({ ...ROSTER, hiring: { dailyPct: 4, maxDailyPct: 2 } });
    assert.deepEqual(paths(issues), ['hiring.dailyPct', 'hiring.maxDailyPct']);
    issues.forEach((issue) => assert.match(issue.message, /^is no longer read: a hire's daily budget is its part of the team's, by its share and queued work; delete it$/));
    assert.deepEqual(config.hiring, DEFAULT_HIRING);
  });

  it('flags a hire cap a current-format file still holds, as no cap counts hires', () => {
    const { config, issues } = parseConfig({ ...ROSTER, hiring: { maxSessions: 4, capRaisedBy: 'lead' } });
    assert.deepEqual(paths(issues), ['hiring.maxSessions', 'hiring.capRaisedBy']);
    issues.forEach((issue) => assert.equal(issue.message, `is no longer read: ${HIRE_CAP_DROPPED}; delete it`));
    assert.deepEqual(config.hiring, DEFAULT_HIRING);
  });

  it('flags hiring.idleHours a current-format file still holds, as no hire retires for being idle', () => {
    const { config, issues } = parseConfig({ ...ROSTER, hiring: { idleHours: 4 } });
    assert.deepEqual(paths(issues), ['hiring.idleHours']);
    assert.equal(issues[0]?.message, `is no longer read: ${IDLE_RETIRE_DROPPED}; delete it`);
    assert.deepEqual(config.hiring, DEFAULT_HIRING);
  });

  it('reads a refresh limit per session, leaving out one for no session or out of bounds (#1543)', () => {
    assert.deepEqual(DEFAULT_REFRESH.sessionContextTokens, {});
    const { config, issues } = parseConfig({
      ...ROSTER,
      refresh: { sessionContextTokens: { alpha: 500_000, bravo: 9_999, carol: 300_000, alpha2: 'large' } },
    });
    assert.deepEqual(paths(issues), ['refresh.sessionContextTokens.bravo', 'refresh.sessionContextTokens.carol', 'refresh.sessionContextTokens.alpha2']);
    assert.equal(issues[1]?.message, 'is not one of the sessions');
    assert.deepEqual(config.refresh, { ...DEFAULT_REFRESH, sessionContextTokens: { alpha: 500_000 } });
    const notMap = parseConfig({ ...ROSTER, refresh: { sessionContextTokens: [500_000] } });
    assert.deepEqual(paths(notMap.issues), ['refresh.sessionContextTokens']);
    assert.deepEqual(notMap.config.refresh.sessionContextTokens, {});
  });

  it('flags refresh.largeWindowContextTokens a current-format file still holds, as one threshold holds for every window (T4083)', () => {
    const { config, issues } = parseConfig({ ...ROSTER, refresh: { contextTokens: 150_000, largeWindowContextTokens: 250_000 } });
    assert.deepEqual(paths(issues), ['refresh.largeWindowContextTokens']);
    assert.equal(issues[0]?.message, `is no longer read: ${LARGE_WINDOW_DROPPED}; delete it`);
    assert.deepEqual(config.refresh, { ...DEFAULT_REFRESH, contextTokens: 150_000 });
  });

  it('reads the terminal teamrig open uses and the room it needs, refusing a terminal it does not know or a bad size', () => {
    assert.deepEqual(parseConfig(ROSTER).config.open, DEFAULT_OPEN);
    assert.deepEqual([DEFAULT_OPEN.headroom.floorMb, DEFAULT_OPEN.headroom.loadMinutes], [undefined, 5], 'a tab floor unset is the queue floor plus a heavy reserve; a tab holds its MB 5 minutes');
    const chosen = { terminal: 'tmux', teamWindow: true, tabProfile: { 'windows-terminal': 'Windows PowerShell', konsole: 'Shell' }, tabShell: { 'windows-terminal': 'powershell', konsole: 'zsh' }, overlay: true, overlayKey: 'Ctrl+O', headroom: { sessionMb: 900, commitMaxPct: 95, closeIdleMinutes: 120, floorMb: 3000, loadMinutes: 8 } };
    const set = parseConfig({ ...ROSTER, open: chosen });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.open, { ...chosen, idle: DEFAULT_IDLE, restriction: { sessions: {} } });
    const bad = parseConfig({ ...ROSTER, open: { terminal: 'iterm', teamWindow: 'yes', overlay: 'on', overlayKey: 'Ctrl+M', headroom: { sessionMb: 99, commitMaxPct: 101, closeIdleMinutes: 0, floorMb: -1, loadMinutes: 0 } } });
    assert.deepEqual(paths(bad.issues).sort(), ['open.headroom.closeIdleMinutes', 'open.headroom.commitMaxPct', 'open.headroom.floorMb', 'open.headroom.loadMinutes', 'open.headroom.sessionMb', 'open.overlay', 'open.overlayKey', 'open.teamWindow', 'open.terminal']);
    assert.match(bad.issues.find((issue) => issue.path === 'open.overlayKey')?.message ?? '', /Ctrl\+M cannot be the overlay key/);
    const short = parseConfig({ ...ROSTER, open: { headroom: { closeIdleMinutes: 5 } } });
    assert.deepEqual([short.issues, short.config.open.headroom.closeIdleMinutes], [[], 5], 'an owner may close quiet tabs after 5 minutes (#3768)');
    assert.deepEqual(paths(parseConfig({ ...ROSTER, open: { headroom: { floorMb: '4096', loadMinutes: 61 } } }).issues).sort(), ['open.headroom.floorMb', 'open.headroom.loadMinutes']);
    assert.match(bad.issues.find((issue) => issue.path === 'open.terminal')?.message ?? '', /expected one of auto, tmux, windows-terminal/);
    assert.deepEqual(bad.config.open, DEFAULT_OPEN);
  });

  it('reads the profile each terminal opens a tab in, refusing a key no terminal has and a name it cannot pass as one argument (T7481)', () => {
    assert.deepEqual(DEFAULT_OPEN.tabProfile, {}, 'unset, every terminal opens its default profile');
    const tabProfile = { auto: 'X', print: 'X', wezterm: 'X', 'windows-terminal': '-p evil', konsole: 'two\nlines', 'gnome-terminal': 'x'.repeat(65), tmux: 3, iterm2: 'Hotkey' };
    const { config, issues } = parseConfig({ ...ROSTER, open: { tabProfile } });
    assert.deepEqual(paths(issues).sort(), ['open.tabProfile.auto', 'open.tabProfile.gnome-terminal', 'open.tabProfile.konsole', 'open.tabProfile.print', 'open.tabProfile.tmux', 'open.tabProfile.wezterm', 'open.tabProfile.windows-terminal']);
    assert.match(issues.find((issue) => issue.path === 'open.tabProfile.wezterm')?.message ?? '', /is not a terminal: expected one of tmux, windows-terminal/);
    assert.match(issues.find((issue) => issue.path === 'open.tabProfile.windows-terminal')?.message ?? '', /not starting with -/);
    assert.deepEqual(config.open.tabProfile, { iterm2: 'Hotkey' }, 'each good row stays; a bad one is left out');
    assert.deepEqual(paths(parseConfig({ ...ROSTER, open: { tabProfile: 'Windows PowerShell' } }).issues), ['open.tabProfile']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, open: { headroom: 5 } }).issues), ['open.headroom']);
  });

  it("reads the team's default model and effort, unset unless given, and refuses a wrong shape of each", () => {
    assert.deepEqual([DEFAULT_OPEN.model, DEFAULT_OPEN.effort], [undefined, undefined]);
    const set = parseConfig({ ...ROSTER, open: { model: 'claude-sonnet-5-5[1m]', effort: 'medium' } });
    assert.deepEqual([set.issues, set.config.open.model, set.config.open.effort], [[], 'claude-sonnet-5-5[1m]', 'medium']);
    const model = parseConfig({ ...ROSTER, open: { model: 'opus 5', effort: 'low' } });
    assert.deepEqual([paths(model.issues), model.config.open.model, model.config.open.effort], [['open.model'], undefined, 'low']);
    const effort = parseConfig({ ...ROSTER, open: { model: 'opus', effort: 'huge' } });
    assert.deepEqual([paths(effort.issues), effort.config.open.model, effort.config.open.effort], [['open.effort'], 'opus', undefined]);
  });

  it('reads the shell each terminal keeps a tab open in, refusing a key no terminal has and a shell it does not take (T7481)', () => {
    assert.deepEqual(DEFAULT_OPEN.tabShell, {}, 'unset, every tab runs the AI CLI alone');
    const tabShell = { auto: 'bash', wezterm: 'bash', 'windows-terminal': 'cmd', konsole: 'fish', tmux: 1, 'gnome-terminal': 'bash', iterm2: 'zsh' };
    const { config, issues } = parseConfig({ ...ROSTER, open: { tabShell } });
    assert.deepEqual(paths(issues).sort(), ['open.tabShell.auto', 'open.tabShell.konsole', 'open.tabShell.tmux', 'open.tabShell.wezterm', 'open.tabShell.windows-terminal']);
    assert.match(issues.find((issue) => issue.path === 'open.tabShell.windows-terminal')?.message ?? '', /expected one of powershell, pwsh, bash, zsh, sh/);
    assert.match(issues.find((issue) => issue.path === 'open.tabShell.wezterm')?.message ?? '', /is not a terminal/);
    assert.deepEqual(config.open.tabShell, { 'gnome-terminal': 'bash', iterm2: 'zsh' }, 'each good row stays; a bad one is left out');
    assert.deepEqual(paths(parseConfig({ ...ROSTER, open: { tabShell: 'powershell' } }).issues), ['open.tabShell']);
  });

  it('reads the most tabs a team keeps open: unset is no cap, and 0, 1001 or a string is refused', () => {
    assert.equal(DEFAULT_OPEN.headroom.maxTabs, undefined, 'a team that never set it keeps every tab it opens');
    const set = parseConfig({ ...ROSTER, open: { headroom: { maxTabs: 6 } } });
    assert.deepEqual(set.issues, []);
    assert.equal(set.config.open.headroom.maxTabs, 6);
    for (const maxTabs of [0, 1001, '6']) {
      const bad = parseConfig({ ...ROSTER, open: { headroom: { maxTabs } } });
      assert.deepEqual(paths(bad.issues), ['open.headroom.maxTabs'], `maxTabs ${String(maxTabs)}`);
      assert.equal(bad.config.open.headroom.maxTabs, undefined);
    }
  });

  it('reads the plugin folders each session loads, refusing a path that is not an absolute folder on one line', () => {
    assert.deepEqual(parseConfig(ROSTER).config.pluginDirs, []);
    const set = parseConfig({ ...ROSTER, pluginDirs: ['/opt/app/teamrig', 'C:/app/plugins/pane', '~/plugins/teamrig'] });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.pluginDirs, ['/opt/app/teamrig', 'C:/app/plugins/pane', '~/plugins/teamrig']);
    const bad = parseConfig({ ...ROSTER, pluginDirs: ['/opt/app/teamrig', 'plugins/teamrig', '/opt/a\nb', 7] });
    assert.deepEqual(paths(bad.issues), ['pluginDirs[1]', 'pluginDirs[2]', 'pluginDirs[3]']);
    assert.match(bad.issues[0]?.message ?? '', /expected an absolute folder path, or one from ~\/, on one line/);
    assert.deepEqual(bad.config.pluginDirs, ['/opt/app/teamrig']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, pluginDirs: '/opt/app/teamrig' }).issues), ['pluginDirs']);
    const long = `/${'p'.repeat(CONFIG_LIMITS.pluginDirs.maxLength)}`;
    assert.deepEqual(paths(parseConfig({ ...ROSTER, pluginDirs: [long] }).issues), ['pluginDirs[0]']);
  });

  it("reads a config's raw plugin folders when it does not load: absolute or ~/ strings only, ~ read from home (#3037)", () => {
    const text = JSON.stringify({ configVersion: 'x', pluginDirs: ['/opt/app/teamrig', '~/plugins/teamrig', 'plugins/teamrig', '/opt/a\nb', 7] });
    assert.deepEqual(rawPluginDirsOf(text, '/srv/u'), ['/opt/app/teamrig', '/srv/u/plugins/teamrig']);
    assert.deepEqual(rawPluginDirsOf(JSON.stringify({ pluginDirs: '/opt/app/teamrig' }), '/srv/u'), []);
    assert.deepEqual(rawPluginDirsOf('[]', '/srv/u'), []);
    assert.deepEqual(rawPluginDirsOf('{ "pluginDirs": ["/opt/app"], not json', '/srv/u'), []);
  });

  it('reads whether the idle pass runs and the sessions it keeps open, refusing a mode it does not know or a session not on the team', () => {
    // A team that sets nothing closes and reopens its idle sessions (T1409).
    // Only the tree's root lead is never closed unless set (T3387).
    // Ten unseen inbox lines reopen a closed session unless set (T3387).
    assert.deepEqual(parseConfig(ROSTER).config.open.idle, { mode: 'on', keepOpen: [], leaders: 'root', reopenUnreadLines: 10, reopenForDueToday: false });
    const set = parseConfig({ ...ROSTER, open: { idle: { mode: 'dry-run', keepOpen: ['bravo'], leaders: 'all', reopenUnreadLines: 0, reopenForDueToday: true } } });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.open.idle, { mode: 'dry-run', keepOpen: ['bravo'], leaders: 'all', reopenUnreadLines: 0, reopenForDueToday: true });
    assert.deepEqual(parseConfig({ ...ROSTER, open: { idle: { mode: 'on' } } }).config.open.idle, { mode: 'on', keepOpen: [], leaders: 'root', reopenUnreadLines: 10, reopenForDueToday: false });
    const bad = parseConfig({ ...ROSTER, open: { idle: { mode: 'always', keepOpen: ['bravo', 'charlie', 7], leaders: 'none', reopenUnreadLines: 1001, reopenForDueToday: 'yes' } } });
    assert.deepEqual(paths(bad.issues).sort(), ['open.idle.keepOpen[1]', 'open.idle.keepOpen[2]', 'open.idle.leaders', 'open.idle.mode', 'open.idle.reopenForDueToday', 'open.idle.reopenUnreadLines']);
    assert.match(bad.issues.find((issue) => issue.path === 'open.idle.mode')?.message ?? '', /expected one of off, dry-run, on/);
    assert.match(bad.issues.find((issue) => issue.path === 'open.idle.leaders')?.message ?? '', /expected one of root, all/);
    assert.match(bad.issues.find((issue) => issue.path === 'open.idle.reopenUnreadLines')?.message ?? '', /0.*1000/);
    assert.match(bad.issues.find((issue) => issue.path === 'open.idle.keepOpen[1]')?.message ?? '', /"charlie" is not one of the sessions/);
    assert.deepEqual(bad.config.open.idle, { mode: 'on', keepOpen: ['bravo'], leaders: 'root', reopenUnreadLines: 10, reopenForDueToday: false });
    assert.deepEqual(paths(parseConfig({ ...ROSTER, open: { idle: { reopenUnreadLines: -1 } } }).issues), ['open.idle.reopenUnreadLines']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, open: { idle: { keepOpen: 'bravo' } } }).issues), ['open.idle.keepOpen']);
  });

  it('reads the sandbox and approval every start passes, the team one and each session one, refusing a sandbox it does not know, a bad approval word or a session not on the team', () => {
    // A team that sets nothing starts every session on the host's own sandbox and approval (T6012).
    assert.deepEqual(parseConfig(ROSTER).config.open.restriction, { sessions: {} });
    const chosen = { sandbox: 'workspace-write', approval: 'on-request', network: false, sessions: { alpha: { sandbox: 'read-only' }, bravo: { approval: 'never', network: true } } };
    const set = parseConfig({ ...ROSTER, open: { restriction: chosen } });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.open.restriction, chosen);
    const bad = parseConfig({
      ...ROSTER,
      open: { restriction: { sandbox: 'external', approval: 'On Request', network: 'off', sessions: { alpha: 'read-only', bravo: { approval: 7, sandbox: 'none', network: 1 }, charlie: { sandbox: 'none' } } } },
    });
    assert.deepEqual(paths(bad.issues).sort(), [
      'open.restriction.approval',
      'open.restriction.network',
      'open.restriction.sandbox',
      'open.restriction.sessions.alpha',
      'open.restriction.sessions.bravo.approval',
      'open.restriction.sessions.bravo.network',
      'open.restriction.sessions.charlie',
    ]);
    assert.match(bad.issues.find((issue) => issue.path === 'open.restriction.network')?.message ?? '', /true or false/);
    assert.match(bad.issues.find((issue) => issue.path === 'open.restriction.sandbox')?.message ?? '', /expected one of read-only, workspace-write, none/);
    assert.match(bad.issues.find((issue) => issue.path === 'open.restriction.approval')?.message ?? '', /lowercase letters and hyphens/);
    assert.match(bad.issues.find((issue) => issue.path === 'open.restriction.sessions.charlie')?.message ?? '', /not one of the sessions/);
    // Each wrong part is left out, so the host's own holds for it; a good part beside it still holds.
    assert.deepEqual(bad.config.open.restriction, { sessions: { bravo: { sandbox: 'none' } } });
    assert.deepEqual(paths(parseConfig({ ...ROSTER, open: { restriction: 'read-only' } }).issues), ['open.restriction']);
  });

  it('reads how a session lists the skills of other areas, name-only unless set, refusing a listing it does not know', () => {
    assert.equal(parseConfig(ROSTER).config.skills.otherAreas, 'name-only');
    for (const listing of ['on', 'user-invocable-only', 'off'] as const) {
      const set = parseConfig({ ...ROSTER, skills: { otherAreas: listing } });
      assert.deepEqual(set.issues, []);
      assert.equal(set.config.skills.otherAreas, listing);
    }
    const bad = parseConfig({ ...ROSTER, skills: { otherAreas: 'hidden' } });
    assert.deepEqual(paths(bad.issues), ['skills.otherAreas']);
    assert.match(bad.issues[0]?.message ?? '', /expected one of on, name-only, user-invocable-only, off/);
    assert.equal(bad.config.skills.otherAreas, 'name-only');
  });

  it('reads what the status line shows, each part on unless turned off, refusing a value that is not true or false', () => {
    assert.deepEqual(parseConfig(ROSTER).config.statusLine, DEFAULT_STATUS_LINE);
    const set = parseConfig({ ...ROSTER, statusLine: { pace: false } });
    assert.deepEqual(set.issues, []);
    assert.deepEqual(set.config.statusLine, { folder: true, branch: true, pace: false });
    const bad = parseConfig({ ...ROSTER, statusLine: { branch: 'no' } });
    assert.deepEqual(paths(bad.issues), ['statusLine.branch']);
    assert.deepEqual(bad.config.statusLine, DEFAULT_STATUS_LINE);
  });

  it('reads the priorities block, each key at its default when absent', () => {
    assert.deepEqual(parseConfig(ROSTER).config.priorities, DEFAULT_PRIORITIES);
    assert.equal(parseConfig(ROSTER).config.priorities.allocationPolicy, 'work-conserving');
    const set = parseConfig({
      ...ROSTER,
      priorities: {
        classes: ['Product', 'Upkeep', 'Tooling'],
        roadmapClass: 'Product',
        maintenanceClass: 'Upkeep',
        defaultClass: 'Tooling',
        allocation: { Product: 70, Upkeep: 20, Tooling: 10 },
        allocationPolicy: 'fixed',
        score: { rankValues: [30, 10], minSizePct: 0.1 },
        startHold: { mode: 'warn', maxInProgress: 2 },
        expedite: { ownerP1: false },
        parkAfterDays: 7,
        improvementsDay: 'mon',
        slicesPerSession: 2,
        maxOwnerDecisions: 8,
      },
    });
    assert.deepEqual(set.issues, []);
    const { priorities } = set.config;
    assert.equal(priorities.improvementsDay, 'mon');
    assert.equal(priorities.slicesPerSession, 2);
    assert.equal(priorities.maxOwnerDecisions, 8);
    assert.deepEqual([priorities.classes, priorities.roadmapClass, priorities.maintenanceClass, priorities.defaultClass], [['Product', 'Upkeep', 'Tooling'], 'Product', 'Upkeep', 'Tooling']);
    assert.deepEqual(priorities.allocation, { Product: 70, Upkeep: 20, Tooling: 10 });
    assert.equal(priorities.allocationPolicy, 'fixed');
    assert.deepEqual([priorities.score.rankValues, priorities.score.minSizePct, priorities.score.maintenanceValue], [[30, 10], 0.1, DEFAULT_PRIORITIES.score.maintenanceValue]);
    assert.deepEqual([priorities.startHold, priorities.expedite, priorities.parkAfterDays], [{ mode: 'warn', maxInProgress: 2 }, { critical: true, ownerP1: false }, 7]);
  });

  it('refuses each bad priorities value, which takes its default', () => {
    const cases: readonly [Record<string, unknown>, string][] = [
      [{ classes: [] }, 'priorities.classes'],
      [{ classes: ['Roadmap', 'Roadmap'] }, 'priorities.classes'],
      [{ classes: ['9lives'] }, 'priorities.classes[0]'],
      [{ maxActiveKeyResults: 0 }, 'priorities.maxActiveKeyResults'],
      [{ slicesPerSession: 0 }, 'priorities.slicesPerSession'],
      [{ slicesPerSession: 6 }, 'priorities.slicesPerSession'],
      [{ slicesPerSession: 1.5 }, 'priorities.slicesPerSession'],
      [{ maxOwnerDecisions: 0 }, 'priorities.maxOwnerDecisions'],
      [{ maxOwnerDecisions: 21 }, 'priorities.maxOwnerDecisions'],
      [{ maxOwnerDecisions: 2.5 }, 'priorities.maxOwnerDecisions'],
      [{ score: { rankValues: [20, -1] } }, 'priorities.score.rankValues[1]'],
      [{ score: { ownerOrderValues: [] } }, 'priorities.score.ownerOrderValues'],
      [{ score: { dueSoonDays: 61 } }, 'priorities.score.dueSoonDays'],
      [{ score: { unblocksShare: 11 } }, 'priorities.score.unblocksShare'],
      [{ score: { minSizePct: 0 } }, 'priorities.score.minSizePct'],
      [{ startHold: { mode: 'ask' } }, 'priorities.startHold.mode'],
      [{ startHold: { maxInProgress: 51 } }, 'priorities.startHold.maxInProgress'],
      [{ expedite: { critical: 'yes' } }, 'priorities.expedite.critical'],
      [{ allocation: { Roadmap: 101 } }, 'priorities.allocation.Roadmap'],
      [{ allocationPolicy: 'strict' }, 'priorities.allocationPolicy'],
      [{ leaderWaitMinutes: -1 }, 'priorities.leaderWaitMinutes'],
      [{ parkAfterDays: 0 }, 'priorities.parkAfterDays'],
      [{ plannedTargetPct: 101 }, 'priorities.plannedTargetPct'],
      [{ improvementsDay: 'someday' }, 'priorities.improvementsDay'],
    ];
    for (const [priorities, path] of cases) {
      const bad = parseConfig({ ...ROSTER, priorities });
      assert.ok(paths(bad.issues).includes(path), `${JSON.stringify(priorities)}: ${JSON.stringify(paths(bad.issues))}`);
    }
    assert.deepEqual(parseConfig({ ...ROSTER, priorities: { score: { rankValues: [20, -1] } } }).config.priorities.score.rankValues, DEFAULT_PRIORITIES.score.rankValues);
    // A value that is no policy reads as fixed, the narrow side of the gate; left out, the default.
    for (const allocationPolicy of ['strict', 'Fixed', 'fixed ', 3, null]) {
      const read = parseConfig({ ...ROSTER, priorities: { allocationPolicy } });
      assert.equal(read.config.priorities.allocationPolicy, 'fixed', JSON.stringify(allocationPolicy));
      assert.ok(paths(read.issues).includes('priorities.allocationPolicy'), JSON.stringify(allocationPolicy));
    }
    assert.equal(parseConfig({ ...ROSTER, priorities: { startHold: { mode: 'warn' } } }).config.priorities.allocationPolicy, 'work-conserving');
  });

  it('flags the cap across the tree it no longer reads, and keeps one slice per session (T2215)', () => {
    const { config, issues } = parseConfig({ ...ROSTER, priorities: { maxOpenSlices: 3 } });
    assert.deepEqual(paths(issues), ['priorities.maxOpenSlices']);
    assert.match(issues[0]?.message ?? '', /^is no longer read: .*priorities\.slicesPerSession open; delete it$/);
    assert.equal(config.priorities.slicesPerSession, DEFAULT_PRIORITIES.slicesPerSession);
  });

  it('names the new key for a hand-written focus block and its wip hold, and reads neither (T2851)', () => {
    const { config, issues } = parseConfig({ ...ROSTER, focus: { slicesPerSession: 2 }, priorities: { wip: { mode: 'warn' } } });
    assert.deepEqual(issues, [
      { path: 'focus', message: 'was renamed: use priorities' },
      { path: 'priorities.wip', message: 'was renamed: use priorities.startHold' },
    ]);
    assert.equal(config.priorities.slicesPerSession, DEFAULT_PRIORITIES.slicesPerSession);
    assert.deepEqual(config.priorities.startHold, DEFAULT_PRIORITIES.startHold);
  });

  it('falls back to the default classes together when the classes, the roles and the allocation disagree', () => {
    const bad = parseConfig({ ...ROSTER, priorities: { classes: ['Product', 'Tooling'], defaultClass: 'Tooling', allocation: { Product: 50, Tooling: 40 } } });
    assert.deepEqual(paths(bad.issues), ['priorities.roadmapClass', 'priorities.maintenanceClass', 'priorities.allocation']);
    assert.match(bad.issues[0]?.message ?? '', /Roadmap is not one of priorities\.classes \(Product, Tooling\)/);
    assert.match(bad.issues[2]?.message ?? '', /the shares sum to 90, not 100/);
    const { classes, roadmapClass, maintenanceClass, defaultClass, allocation } = bad.config.priorities;
    assert.deepEqual({ classes, roadmapClass, maintenanceClass, defaultClass, allocation }, {
      classes: DEFAULT_PRIORITIES.classes,
      roadmapClass: DEFAULT_PRIORITIES.roadmapClass,
      maintenanceClass: DEFAULT_PRIORITIES.maintenanceClass,
      defaultClass: DEFAULT_PRIORITIES.defaultClass,
      allocation: DEFAULT_PRIORITIES.allocation,
    });
    const unknown = parseConfig({ ...ROSTER, priorities: { allocation: { Roadmap: 60, Maintenance: 25, Tooling: 15 } } });
    assert.deepEqual(paths(unknown.issues), ['priorities.allocation.Tooling']);
  });

  it('reads where the team sits in a tree, and leaves it unset in an older config', () => {
    assert.equal(parseConfig(ROSTER).config.team, undefined);
    assert.deepEqual(parseConfig({ ...ROSTER, team: { id: 'web' } }).config.team, { id: 'web' });
    const child = parseConfig({ ...ROSTER, team: { id: 'web', parent: 'app' } });
    assert.deepEqual(child.issues, []);
    assert.deepEqual(child.config.team, { id: 'web', parent: 'app' });
  });

  it("keeps the team's project folder, and refuses a relative one", () => {
    const kept = parseConfig({ ...ROSTER, team: { id: 'web', parent: 'app', project: '/srv/web' } });
    assert.deepEqual(kept.issues, []);
    for (const rooted of ['\\srv\\web', '\\\\host\\web', 'D:\\web']) {
      assert.deepEqual(parseConfig({ ...ROSTER, team: { id: 'web', project: rooted } }).issues, [], rooted);
    }
    assert.deepEqual(kept.config.team, { id: 'web', parent: 'app', project: '/srv/web' });
    const relative = parseConfig({ ...ROSTER, team: { id: 'web', project: 'web/app' } });
    assert.deepEqual(relative.issues, [{ path: 'team.project', message: 'expected an absolute folder path, one from ~/, or the name of a repository in delivery.repos, on one line (got "web/app")' }]);
    assert.deepEqual(relative.config.team, { id: 'web' });
    const itself = parseConfig({ ...ROSTER, team: { id: 'web', parent: 'web', project: '/srv/web' } });
    assert.deepEqual(itself.config.team, { id: 'web', project: '/srv/web' });
  });

  it('refuses a team section that is not an object, has no id, or names itself or a bad id as parent', () => {
    const notObject = parseConfig({ ...ROSTER, team: 'web' });
    assert.deepEqual(paths(notObject.issues), ['team']);
    assert.equal(notObject.config.team, undefined);
    const noId = parseConfig({ ...ROSTER, team: { parent: 'app' } });
    assert.deepEqual(paths(noId.issues), ['team.id']);
    assert.equal(noId.config.team, undefined);
    const itself = parseConfig({ ...ROSTER, team: { id: 'web', parent: 'web' } });
    assert.deepEqual(itself.issues, [{ path: 'team.parent', message: 'is the team itself; a root team has no parent' }]);
    assert.deepEqual(itself.config.team, { id: 'web' });
    const bad = parseConfig({ ...ROSTER, team: { id: 'web', parent: 'App/Lead' } });
    assert.deepEqual(paths(bad.issues), ['team.parent']);
    assert.deepEqual(bad.config.team, { id: 'web' });
  });

  it('reads team.detached: the parent left, the first id and the away ids, with away empty when absent (T5469)', () => {
    const full = parseConfig({ ...ROSTER, team: { id: 'web', detached: { from: 'app', firstId: 5500, away: ['T12', 'T40'] } } });
    assert.deepEqual(full.issues, []);
    assert.deepEqual(full.config.team, { id: 'web', detached: { from: 'app', firstId: 5500, away: ['T12', 'T40'] } });
    const bare = parseConfig({ ...ROSTER, team: { id: 'web', detached: { from: 'app', firstId: 7 } } });
    assert.deepEqual(bare.issues, []);
    assert.deepEqual(bare.config.team, { id: 'web', detached: { from: 'app', firstId: 7, away: [] } });
  });

  it('refuses a team.detached beside a parent, or with no from, a bad first id or a bad away id (T5469)', () => {
    const beside = parseConfig({ ...ROSTER, team: { id: 'web', parent: 'app', detached: { from: 'app', firstId: 9 } } });
    assert.deepEqual(beside.issues, [{ path: 'team.detached', message: 'is set beside team.parent; a detached team is a root team: drop one of them' }]);
    assert.deepEqual(beside.config.team, { id: 'web', parent: 'app' });
    const noFrom = parseConfig({ ...ROSTER, team: { id: 'web', detached: { firstId: 9 } } });
    assert.deepEqual(paths(noFrom.issues), ['team.detached.from']);
    assert.deepEqual(noFrom.config.team, { id: 'web' });
    const noFirst = parseConfig({ ...ROSTER, team: { id: 'web', detached: { from: 'app' } } });
    assert.deepEqual(noFirst.issues, [{ path: 'team.detached.firstId', message: 'is required' }]);
    for (const firstId of [0, 1.5, '9']) {
      assert.deepEqual(paths(parseConfig({ ...ROSTER, team: { id: 'web', detached: { from: 'app', firstId } } }).issues), ['team.detached.firstId'], String(firstId));
    }
    const badAway = parseConfig({ ...ROSTER, team: { id: 'web', detached: { from: 'app', firstId: 9, away: ['T0', 'x'] } } });
    assert.deepEqual(paths(badAway.issues), ['team.detached.away[0]', 'team.detached.away[1]']);
    assert.deepEqual(badAway.config.team, { id: 'web' });
    const notObject = parseConfig({ ...ROSTER, team: { id: 'web', detached: 'app' } });
    assert.deepEqual(paths(notObject.issues), ['team.detached']);
  });

  it('reads team.moved: the machine the team moved to and when (T6037)', () => {
    const read = parseConfig({ ...ROSTER, team: { id: 'web', moved: { to: 'new-laptop', at: '2026-12-04T13:00:00.000Z' } } });
    assert.deepEqual(read.issues, []);
    assert.deepEqual(read.config.team, { id: 'web', moved: { to: 'new-laptop', at: '2026-12-04T13:00:00.000Z' } });
  });

  it('refuses a team.moved with no machine, a machine name that breaks a line, or a time that is no UTC time (T6037)', () => {
    const at = '2026-12-04T13:00:00Z';
    assert.deepEqual(paths(parseConfig({ ...ROSTER, team: { id: 'web', moved: { at } } }).issues), ['team.moved.to']);
    assert.deepEqual(paths(parseConfig({ ...ROSTER, team: { id: 'web', moved: { to: 'box\nREFUSED', at } } }).issues), ['team.moved.to']);
    for (const bad of ['yesterday', '2026-12-04', '2026-12-04T13:00:00+02:00', '2026-13-45T99:00:00Z']) {
      const read = parseConfig({ ...ROSTER, team: { id: 'web', moved: { to: 'box', at: bad } } });
      assert.deepEqual(paths(read.issues), ['team.moved.at'], bad);
      assert.equal(read.config.team?.moved, undefined, bad);
    }
    assert.deepEqual(paths(parseConfig({ ...ROSTER, team: { id: 'web', moved: 'box' } }).issues), ['team.moved']);
  });

  it('ignores keys it does not know, including $schema', () => {
    const { issues } = parseConfig({ ...ROSTER, $schema: './config.schema.json', futureKey: { any: 1 } });
    assert.deepEqual(issues, []);
  });
});

describe('parseConfig budget', () => {
  it('reads every budget key a team sets', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      budget: {
        enabled: true,
        account: 'work',
        accountLead: 'app',
        weeklyLimitW: 680_000_000,
        pinRateToLimit: true,
        homePartPct: 60,
        subagentWeight: 2.15,
        modelWeights: [{ model: 'claude-fable', weight: 4.4 }],
        extraWPerUsd: 120_000,
        reset: { weekday: 'wed', timeUtc: '01:00' },
        resets: [{ kind: 'full', count: 1, expiresUtc: '2026-12-10 22:00', note: 'one week cleared' }],
        targetPct: 99,
        reservePct: 1,
        shareFloorPct: 20,
        paceEndHoursBeforeReset: 2,
        sessions: { alpha: { share: 2 }, bravo: { share: 0.5 } },
        pauseByPriority: true,
        warnAtPct: [50, 100, 150],
        fiveHourWarnPct: 70,
        paceTolerancePct: 1,
        overAction: 'ask-lead',
        escalate: 'session',
        weekTrim: 'auto',
        weekTrimDefault: 'skip',
        quietHours: { startUtc: '22:00', endUtc: '06:00', action: 'ask', paceWeight: 0.25 },
        lift: { maxStopPct: 98, reserveStopPct: 99.5 },
        statusSnapshotDir: '/srv/usage/live',
        maxBytesPerHook: 2_000_000,
      },
    });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.budget, {
      enabled: true,
      account: 'work',
      accountLead: 'app',
      weeklyLimitW: 680_000_000,
      pinRateToLimit: true,
      homePartPct: 60,
      subagentWeight: 2.15,
      modelWeights: [{ model: 'claude-fable', weight: 4.4 }],
      extraWPerUsd: 120_000,
      reset: { weekday: 'wed', timeUtc: '01:00' },
      resets: [{ kind: 'full', count: 1, expiresUtc: '2026-12-10 22:00', usedUtc: [], note: 'one week cleared' }],
      targetPct: 99,
      reservePct: 1,
      shareFloorPct: 20,
      paceEndHoursBeforeReset: 2,
      sessions: { alpha: { share: 2 }, bravo: { share: 0.5 } },
      pauseByPriority: true,
      warnAtPct: [50, 100, 150],
      fiveHourWarnPct: 70,
      paceTolerancePct: 1,
      overAction: 'ask-lead',
      escalate: 'session',
      weekTrim: 'auto',
      weekTrimDefault: 'skip',
      quietHours: { startUtc: '22:00', endUtc: '06:00', action: 'ask', paceWeight: 0.25 },
      lift: { maxStopPct: 98, reserveStopPct: 99.5 },
      statusSnapshotDir: '/srv/usage/live',
      maxBytesPerHook: 2_000_000,
    });
  });

  describe('under a team above', () => {
    /** The keys of the account's week the team above reads, all set and none the default. */
    const ABOVE: AccountBudget = {
      enabled: true,
      account: 'work',
      accountLead: 'app',
      weeklyLimitW: 680_000_000,
      pinRateToLimit: true,
      homePartPct: 60,
      subagentWeight: 2.15,
      modelWeights: [{ model: 'claude-fable', weight: 4.4 }],
      extraWPerUsd: 120_000,
      reset: { weekday: 'wed', timeUtc: '01:00' },
      resets: [{ kind: 'fable', count: 3, expiresUtc: '2027-03-09 07:59', usedUtc: ['2026-11-12 10:00'] }],
    };

    it("takes the team above's keys of the account's week for those it leaves unset", () => {
      const { config, issues } = parseConfig({ ...ROSTER, budget: { targetPct: 90 } }, ABOVE);
      assert.deepEqual(issues, []);
      assert.deepEqual(config.budget, { ...DEFAULT_BUDGET, ...ABOVE, targetPct: 90 });
    });

    it('keeps the keys it states, a budget turned off among them, and takes the rest from above', () => {
      const { config, issues } = parseConfig({ ...ROSTER, budget: { enabled: false, account: 'work', weeklyLimitW: 500_000_000 } }, ABOVE);
      assert.deepEqual(issues, []);
      assert.deepEqual(config.budget, { ...DEFAULT_BUDGET, ...ABOVE, enabled: false, weeklyLimitW: 500_000_000 });
    });

    it("reports a key it sets wrong and takes the team above's instead", () => {
      const { config, issues } = parseConfig({ ...ROSTER, budget: { weeklyLimitW: -1 } }, ABOVE);
      assert.deepEqual(paths(issues), ['budget.weeklyLimitW']);
      assert.equal(config.budget.weeklyLimitW, ABOVE.weeklyLimitW);
    });

    it("keeps the team above's pinned rate under a weekly limit of its own, and drops it with its own off (T5468)", () => {
      assert.equal(parseConfig({ ...ROSTER, budget: { weeklyLimitW: 500_000_000 } }, ABOVE).config.budget.pinRateToLimit, true);
      assert.equal(parseConfig({ ...ROSTER, budget: { pinRateToLimit: false } }, ABOVE).config.budget.pinRateToLimit, false);
    });

    it("keeps the team above's home part, and takes the whole week with its own pin off (T5468)", () => {
      assert.equal(parseConfig({ ...ROSTER, budget: { targetPct: 90 } }, ABOVE).config.budget.homePartPct, 60);
      assert.equal(parseConfig({ ...ROSTER, budget: { homePartPct: 40 } }, ABOVE).config.budget.homePartPct, 40);
      const { config, issues } = parseConfig({ ...ROSTER, budget: { pinRateToLimit: false } }, ABOVE);
      assert.deepEqual(paths(issues), ['budget.homePartPct']);
      assert.equal(config.budget.homePartPct, 100);
    });

    it('takes none of them when it names another account', () => {
      const own = { ...ROSTER, budget: { account: 'home' } };
      assert.deepEqual(parseConfig(own, ABOVE).config.budget, parseConfig(own).config.budget);
    });

    it("keeps its own share floor, never the team above's, and may name another main lead (T2215)", () => {
      const above: BudgetConfig = { ...DEFAULT_BUDGET, ...ABOVE, shareFloorPct: 30 };
      assert.equal(parseConfig({ ...ROSTER, budget: {} }, above).config.budget.shareFloorPct, DEFAULT_BUDGET.shareFloorPct);
      assert.equal(parseConfig({ ...ROSTER, budget: { shareFloorPct: 0 } }, above).config.budget.shareFloorPct, 0);
      assert.equal(parseConfig({ ...ROSTER, budget: { accountLead: 'web' } }, above).config.budget.accountLead, 'web');
    });
  });

  it('holds no resets beside the weekly one when the team lists none (T2450)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.budget.resets, []);
  });

  it('reads reset grants with their uses, and an empty list as none (T2450)', () => {
    const grants = [
      { kind: 'fable', count: 3, expiresUtc: '2027-03-09 07:59', usedUtc: ['2026-11-12 10:00'] },
      { kind: 'full', count: 1, expiresUtc: '2026-12-10 22:00' },
    ];
    const { config, issues } = parseConfig({ ...ROSTER, budget: { resets: grants } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.budget.resets, [grants[0], { ...grants[1], usedUtc: [] }]);
    assert.deepEqual(parseConfig({ ...ROSTER, budget: { resets: [] } }).config.budget.resets, []);
  });

  it('reads the other accounts as a stock with no expiry (T939)', () => {
    const accounts = { kind: 'account', count: 2, usedUtc: ['2026-11-12 10:00'], note: 'two more seats' };
    const { config, issues } = parseConfig({ ...ROSTER, budget: { resets: [accounts, { kind: 'account', count: 1 }] } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.budget.resets, [accounts, { kind: 'account', count: 1, usedUtc: [] }]);
  });

  it('drops a reset grant it cannot read whole and keeps the others (T2450)', () => {
    const good = { kind: 'full', count: 1, expiresUtc: '2026-12-10 22:00', usedUtc: [] };
    for (const [grant, path, message] of [
      [{ kind: 'opus', count: 1, expiresUtc: '2026-12-10 22:00' }, 'budget.resets[0].kind', 'expected one of fable, full, account (got "opus")'],
      [{ kind: 'account', count: 2, expiresUtc: '2026-12-10 22:00' }, 'budget.resets[0].expiresUtc', 'is not for kind account'],
      [{ kind: 'account', count: 1, usedUtc: ['2026-11-12 10:00', '2026-11-13 10:00'] }, 'budget.resets[0].usedUtc', 'lists 2 uses of a grant of 1'],
      [{ kind: 'full', expiresUtc: '2026-12-10 22:00' }, 'budget.resets[0].count', 'is required'],
      [{ kind: 'full', count: 0, expiresUtc: '2026-12-10 22:00' }, 'budget.resets[0].count', 'expected an integer from 1 to 20, got 0'],
      [{ kind: 'full', count: 1, expiresUtc: '2026-02-30 10:00' }, 'budget.resets[0].expiresUtc', 'expected a UTC time as YYYY-MM-DD HH:MM'],
      [{ kind: 'full', count: 1, expiresUtc: '2026-12-10' }, 'budget.resets[0].expiresUtc', 'expected a UTC time as YYYY-MM-DD HH:MM'],
      [{ kind: 'full', count: 1, expiresUtc: '2026-12-10 22:00', usedUtc: ['11-12 10:00'] }, 'budget.resets[0].usedUtc[0]', 'expected a UTC time as YYYY-MM-DD HH:MM'],
      [{ kind: 'full', count: 1, expiresUtc: '2026-12-10 22:00', usedUtc: ['2026-11-12 10:00', '2026-11-13 10:00'] }, 'budget.resets[0].usedUtc', 'lists 2 uses of a grant of 1'],
      [{ kind: 'full', count: 1, expiresUtc: '2026-12-10 22:00', note: 'two\nlines' }, 'budget.resets[0].note', undefined],
      ['full', 'budget.resets[0]', 'expected an object, got "full"'],
    ] as const) {
      const { config, issues } = parseConfig({ ...ROSTER, budget: { resets: [grant, good] } });
      assert.deepEqual(paths(issues), [path], JSON.stringify(grant));
      if (message !== undefined) {
        assert.equal(issues[0]?.message.startsWith(message), true, `${JSON.stringify(grant)}: ${issues[0]?.message ?? ''}`);
      }
      assert.deepEqual(config.budget.resets, [good], JSON.stringify(grant));
    }
  });

  it('refuses more than 20 reset grants and holds none (T2450)', () => {
    const grant = { kind: 'fable', count: 1, expiresUtc: '2027-03-09 07:59' };
    const { config, issues } = parseConfig({ ...ROSTER, budget: { resets: Array.from({ length: 21 }, () => grant) } });
    assert.deepEqual(paths(issues), ['budget.resets']);
    assert.deepEqual(config.budget.resets, []);
  });

  it('weighs every model alike when the team lists no model weights (T2454)', () => {
    assert.deepEqual(parseConfig(ROSTER).config.budget.modelWeights, []);
  });

  it('reads model weights, and an empty list as none (T2454)', () => {
    const weights = [
      { model: 'claude-fable', weight: 4.4 },
      { model: 'claude-haiku', weight: 0.5 },
    ];
    const { config, issues } = parseConfig({ ...ROSTER, budget: { modelWeights: weights } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.budget.modelWeights, weights);
    assert.deepEqual(parseConfig({ ...ROSTER, budget: { modelWeights: [] } }).config.budget.modelWeights, []);
  });

  it('drops a model weight it cannot read whole and keeps the others (T2454)', () => {
    const good = { model: 'claude-fable', weight: 4.4 };
    for (const [entry, path, message] of [
      [{ weight: 2 }, 'budget.modelWeights[0].model', 'is required'],
      [{ model: '', weight: 2 }, 'budget.modelWeights[0].model', undefined],
      [{ model: 'claude-\nopus', weight: 2 }, 'budget.modelWeights[0].model', undefined],
      [{ model: 'claude-opus' }, 'budget.modelWeights[0].weight', 'is required'],
      [{ model: 'claude-opus', weight: 0 }, 'budget.modelWeights[0].weight', 'expected a number from 0.1 to 20, got 0'],
      [{ model: 'claude-opus', weight: 21 }, 'budget.modelWeights[0].weight', 'expected a number from 0.1 to 20, got 21'],
      ['claude-opus', 'budget.modelWeights[0]', 'expected an object, got "claude-opus"'],
    ] as const) {
      const { config, issues } = parseConfig({ ...ROSTER, budget: { modelWeights: [entry, good] } });
      assert.deepEqual(paths(issues), [path], JSON.stringify(entry));
      if (message !== undefined) {
        assert.equal(issues[0]?.message.startsWith(message), true, `${JSON.stringify(entry)}: ${issues[0]?.message ?? ''}`);
      }
      assert.deepEqual(config.budget.modelWeights, [good], JSON.stringify(entry));
    }
  });

  it('reports a model listed twice, and more than 10 model weights (T2454)', () => {
    const twice = parseConfig({ ...ROSTER, budget: { modelWeights: [{ model: 'claude-fable', weight: 4 }, { model: 'claude-fable', weight: 5 }] } });
    assert.deepEqual(paths(twice.issues), ['budget.modelWeights[1].model']);
    const many = parseConfig({ ...ROSTER, budget: { modelWeights: Array.from({ length: 11 }, (_, index) => ({ model: `m${index}`, weight: 1 })) } });
    assert.deepEqual(paths(many.issues), ['budget.modelWeights']);
    assert.deepEqual(many.config.budget.modelWeights, []);
  });

  it('reads no main lead and the default floor when the team sets neither (T2215)', () => {
    const { budget } = parseConfig(ROSTER).config;
    assert.equal(budget.accountLead, undefined);
    assert.equal(budget.shareFloorPct, 10);
  });

  it('refuses a floor off its whole-number 0 to 50 range and a main lead that is no team id (T2215)', () => {
    for (const [budget, path] of [
      [{ shareFloorPct: -1 }, 'budget.shareFloorPct'],
      [{ shareFloorPct: 2.5 }, 'budget.shareFloorPct'],
      [{ accountLead: '' }, 'budget.accountLead'],
      [{ accountLead: 7 }, 'budget.accountLead'],
    ] as const) {
      const { config, issues } = parseConfig({ ...ROSTER, budget });
      assert.deepEqual(paths(issues), [path], JSON.stringify(budget));
      assert.equal(config.budget.shareFloorPct, DEFAULT_BUDGET.shareFloorPct);
      assert.equal(config.budget.accountLead, undefined);
    }
  });

  it('reports a quiet pace weight out of 0..1 and keeps the quiet hours without it', () => {
    const { config, issues } = parseConfig({ ...ROSTER, budget: { quietHours: { startUtc: '22:00', endUtc: '06:00', action: 'ask', paceWeight: 1.5 } } });
    assert.deepEqual(paths(issues), ['budget.quietHours.paceWeight']);
    assert.deepEqual(config.budget.quietHours, { startUtc: '22:00', endUtc: '06:00', action: 'ask' });
  });

  it('keeps the reserve stop % at or above the lift stop %', () => {
    const { config, issues } = parseConfig({ ...ROSTER, budget: { lift: { maxStopPct: 99, reserveStopPct: 95 } } });
    assert.deepEqual(paths(issues), ['budget.lift.reserveStopPct']);
    assert.deepEqual(config.budget.lift, { maxStopPct: 99, reserveStopPct: 99 });
  });

  it('gives a listed session without a share the default share', () => {
    const { config, issues } = parseConfig({ ...ROSTER, budget: { sessions: { alpha: {} } } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.budget.sessions, { alpha: { share: 1 } });
  });

  it('flags the fixed daily budgets this format no longer reads, instead of ignoring them', () => {
    const { config, issues } = parseConfig({ ...ROSTER, budget: { dailyPct: 10, maxDailyPct: 12, sessions: { alpha: { share: 2, dailyPct: 1 } } } });
    assert.deepEqual(paths(issues), ['budget.dailyPct', 'budget.maxDailyPct', 'budget.sessions.alpha.dailyPct']);
    issues.forEach((issue) => assert.match(issue.message, /^is no longer read: .*; delete it$/));
    assert.deepEqual(config.budget, { ...DEFAULT_BUDGET, sessions: { alpha: { share: 2 } } });
  });

  it('warns at 80% of the five-hour window unless told, and refuses a mark outside 1 to 100', () => {
    assert.equal(parseConfig(ROSTER).config.budget.fiveHourWarnPct, 80);
    for (const [bad, got] of [[0, '0'], [101, '101'], ['high', '"high"']] as const) {
      const { config, issues } = parseConfig({ ...ROSTER, budget: { fiveHourWarnPct: bad } });
      assert.deepEqual(paths(issues), ['budget.fiveHourWarnPct']);
      assert.equal(issues[0]?.message, `expected a number from 1 to 100, got ${got}`);
      assert.equal(config.budget.fiveHourWarnPct, 80);
    }
  });

  it('refuses out-of-range numbers, unknown words and malformed parts, keeping the defaults', () => {
    const { config, issues } = parseConfig({
      ...ROSTER,
      budget: {
        account: 'work\nhome',
        accountLead: 'App/Lead',
        weeklyLimitW: 12.5,
        subagentWeight: 11,
        extraWPerUsd: 999,
        reset: { weekday: 'someday', timeUtc: '1am' },
        targetPct: 0,
        reservePct: 60,
        shareFloorPct: 51,
        paceEndHoursBeforeReset: 49,
        sessions: { alpha: { share: -1 }, carol: { share: 1 }, bravo: 'half' },
        pauseByPriority: 'yes',
        warnAtPct: [80, 0, 'x'],
        fiveHourWarnPct: 101,
        paceTolerancePct: 11,
        overAction: 'stop',
        escalate: 'always',
        weekTrim: 'sometimes',
        weekTrimDefault: 'maybe',
        quietHours: { startUtc: '22:00', endUtc: '25:00', action: 'nap' },
        lift: { maxStopPct: 0, reserveStopPct: 101 },
        statusSnapshotDir: '',
        maxBytesPerHook: 10,
      },
    });
    assert.deepEqual(paths(issues).sort(), [
      'budget.account',
      'budget.accountLead',
      'budget.escalate',
      'budget.extraWPerUsd',
      'budget.fiveHourWarnPct',
      'budget.lift.maxStopPct',
      'budget.lift.reserveStopPct',
      'budget.maxBytesPerHook',
      'budget.overAction',
      'budget.paceEndHoursBeforeReset',
      'budget.paceTolerancePct',
      'budget.pauseByPriority',
      'budget.quietHours.action',
      'budget.quietHours.endUtc',
      'budget.reservePct',
      'budget.reset.timeUtc',
      'budget.reset.weekday',
      'budget.sessions.alpha.share',
      'budget.sessions.bravo',
      'budget.sessions.carol',
      'budget.shareFloorPct',
      'budget.statusSnapshotDir',
      'budget.subagentWeight',
      'budget.targetPct',
      'budget.warnAtPct[1]',
      'budget.warnAtPct[2]',
      'budget.weekTrim',
      'budget.weekTrimDefault',
      'budget.weeklyLimitW',
    ]);
    assert.deepEqual(config.budget, { ...DEFAULT_BUDGET, sessions: { alpha: { share: 1 } }, warnAtPct: [80] });
    const overAction = issues.find((issue) => issue.path === 'budget.overAction');
    assert.equal(overAction?.message, 'expected one of warn, ask-lead, ask, block (got "stop")');
  });

  it('leaves the rate unpinned by default, and refuses a pin with no weekly limit or one not a boolean (T5468)', () => {
    assert.equal(parseConfig(ROSTER).config.budget.pinRateToLimit, false);
    for (const [pin, message] of [
      [true, 'needs budget.weeklyLimitW, the rate it pins the week to'],
      ['yes', 'expected true or false, got "yes"'],
    ] as const) {
      const { config, issues } = parseConfig({ ...ROSTER, budget: { pinRateToLimit: pin } });
      assert.deepEqual(issues.map((issue) => [issue.path, issue.message]), [['budget.pinRateToLimit', message]]);
      assert.equal(config.budget.pinRateToLimit, false);
    }
  });

  it('gives the home the whole week by default, and refuses a part out of range, not a number or with no pinned rate (T5468)', () => {
    assert.equal(parseConfig(ROSTER).config.budget.homePartPct, 100);
    const pinned = { weeklyLimitW: 680_000_000, pinRateToLimit: true };
    assert.equal(parseConfig({ ...ROSTER, budget: { ...pinned, homePartPct: 60 } }).config.budget.homePartPct, 60);
    for (const part of [0, 101, 'x']) {
      const { config, issues } = parseConfig({ ...ROSTER, budget: { ...pinned, homePartPct: part } });
      assert.deepEqual(paths(issues), ['budget.homePartPct']);
      assert.equal(config.budget.homePartPct, 100);
    }
    const { config, issues } = parseConfig({ ...ROSTER, budget: { homePartPct: 60 } });
    assert.deepEqual(issues, [{ path: 'budget.homePartPct', message: 'needs budget.pinRateToLimit, since the status line counts every home of the account' }]);
    assert.equal(config.budget.homePartPct, 100);
  });

  it('refuses a target and reserve that pass 100% of the week', () => {
    const { issues } = parseConfig({ ...ROSTER, budget: { targetPct: 99.5, reservePct: 1 } });
    assert.deepEqual(issues, [{ path: 'budget.reservePct', message: 'with targetPct it passes 100% of the week (99.5 + 1)' }]);
  });

  it('refuses a reset or quiet hours that are not objects, or miss a key', () => {
    const { config, issues } = parseConfig({ ...ROSTER, budget: { reset: 'wed', quietHours: { startUtc: '22:00', action: 'ask' } } });
    assert.deepEqual(paths(issues), ['budget.reset', 'budget.quietHours.endUtc']);
    assert.equal(config.budget.reset, undefined);
    assert.equal(config.budget.quietHours, undefined);
  });

  it('refuses quiet hours that end when they start', () => {
    const { config, issues } = parseConfig({ ...ROSTER, budget: { quietHours: { startUtc: '22:00', endUtc: '22:00', action: 'warn' } } });
    assert.deepEqual(issues, [{ path: 'budget.quietHours.endUtc', message: 'is the start time; quiet hours need a start and a different end' }]);
    assert.equal(config.budget.quietHours, undefined);
  });

  it('refuses a budget block in the delivery block, its old place, and points at its new place', () => {
    const { config, issues } = parseConfig({ ...ROSTER, delivery: { budget: { enabled: true } } });
    assert.deepEqual(issues, [{ path: 'delivery.budget', message: 'was moved: use the top-level budget block' }]);
    assert.equal(config.budget.enabled, false);
  });
});

describe('parseConfig: the decision card', () => {
  it('reads whether a wait on the owner needs a decision card, and falls back to the default on a wrong one', () => {
    assert.equal(parseConfig(ROSTER).config.register.requireDecisionCard, true);
    assert.equal(parseConfig({ ...ROSTER, register: { requireDecisionCard: false } }).config.register.requireDecisionCard, false);
    const { config, issues } = parseConfig({ ...ROSTER, register: { requireDecisionCard: 'yes' } });
    assert.deepEqual([paths(issues), config.register.requireDecisionCard], [['register.requireDecisionCard'], true]);
  });
});

describe('parseConfig: featureHints (T4584)', () => {
  it('dismisses nothing by default, and keeps the config keys given', () => {
    assert.deepEqual(parseConfig(ROSTER).config.featureHints, { dismiss: [] });
    const { config, issues } = parseConfig({ ...ROSTER, featureHints: { dismiss: ['github.statusPush', 'open.idle.reopenForDueToday'] } });
    assert.deepEqual([issues, config.featureHints.dismiss], [[], ['github.statusPush', 'open.idle.reopenForDueToday']]);
  });

  it('drops an entry that is no config key, and refuses a list past its cap', () => {
    const named = parseConfig({ ...ROSTER, featureHints: { dismiss: ['github.statusPush', 'statusPush', 'github status'] } });
    assert.deepEqual([paths(named.issues), named.config.featureHints.dismiss], [['featureHints.dismiss[1]', 'featureHints.dismiss[2]'], ['github.statusPush']]);
    const many = parseConfig({ ...ROSTER, featureHints: { dismiss: Array.from({ length: 65 }, (_, index) => `area.key${index}`) } });
    assert.deepEqual([paths(many.issues), many.config.featureHints.dismiss], [['featureHints.dismiss'], []]);
  });
});

describe('parseConfig: the owner decision batches', () => {
  it('reads no batch times, a batch at 5 and no dedicated owners nor own-meeting teams by default', () => {
    assert.deepEqual(parseConfig(ROSTER).config.decisions, { batchTimesUtc: [], batchAt: 5, dedicatedOwners: [], ownMeetingTeams: [] });
  });

  it('keeps valid batch times, count and dedicated owners and own-meeting teams', () => {
    const decisions = { batchTimesUtc: ['13:03', '19:03'], batchAt: 0, dedicatedOwners: ['ledger', 'pricing'], ownMeetingTeams: ['web'] };
    const { config, issues } = parseConfig({ ...ROSTER, decisions });
    assert.deepEqual([issues, config.decisions], [[], decisions]);
  });

  it('drops a time that is no HH:MM and falls back on a count out of bounds', () => {
    const { config, issues } = parseConfig({ ...ROSTER, decisions: { batchTimesUtc: ['13:03', '25:00'], batchAt: 51 } });
    assert.deepEqual(paths(issues).sort(), ['decisions.batchAt', 'decisions.batchTimesUtc[1]']);
    assert.deepEqual(config.decisions, { batchTimesUtc: ['13:03'], batchAt: 5, dedicatedOwners: [], ownMeetingTeams: [] });
  });

  it('drops a dedicated owner that is no session name, and refuses a list past its cap', () => {
    const named = parseConfig({ ...ROSTER, decisions: { dedicatedOwners: ['ledger', 'Ledger Team'] } });
    assert.deepEqual([paths(named.issues), named.config.decisions.dedicatedOwners], [['decisions.dedicatedOwners[1]'], ['ledger']]);
    const many = parseConfig({ ...ROSTER, decisions: { dedicatedOwners: Array.from({ length: 33 }, (_, index) => `area${index}`) } });
    assert.deepEqual([paths(many.issues), many.config.decisions.dedicatedOwners], [['decisions.dedicatedOwners'], []]);
  });

  it('drops an own-meeting team that is no team name, and refuses a list past its cap (#1430)', () => {
    const named = parseConfig({ ...ROSTER, decisions: { ownMeetingTeams: ['web', 'Web Team'] } });
    assert.deepEqual([paths(named.issues), named.config.decisions.ownMeetingTeams], [['decisions.ownMeetingTeams[1]'], ['web']]);
    const many = parseConfig({ ...ROSTER, decisions: { ownMeetingTeams: Array.from({ length: 33 }, (_, index) => `team${index}`) } });
    assert.deepEqual([paths(many.issues), many.config.decisions.ownMeetingTeams], [['decisions.ownMeetingTeams'], []]);
  });

  // T2256: the meeting asks only in plain text, so a config still naming askWith is told to delete it.
  it('flags askWith as no longer read, whatever its value, and reads the rest', () => {
    for (const askWith of ['picker', 'text', 'cards', true]) {
      const { config, issues } = parseConfig({ ...ROSTER, decisions: { askWith, batchAt: 3 } });
      assert.deepEqual([paths(issues), config.decisions], [['decisions.askWith'], { batchTimesUtc: [], batchAt: 3, dedicatedOwners: [], ownMeetingTeams: [] }]);
      assert.match(issues[0]?.message ?? '', /is no longer read: the daily meeting asks the owner each decision in plain text.*; delete it$/);
    }
  });
});

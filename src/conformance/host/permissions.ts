import assert from 'node:assert/strict';
import { isStringArray, type HostBlockRule, type HostDenyRules, type HostPermissions, type HostTrustedRoutes, type JsonRecord, type PermissionsAnswer, type PermissionsDocument, type PermissionsReading, type TrustedRoutesPlan } from '../../plugin-api/index.ts';
import { defineContract, type ContractCase, type Subject } from '../contract.ts';

/** The permission rules a case has the host's settings hold; a list left out is one the settings do not have. */
export interface WorldRules {
  readonly allow?: readonly string[];
  readonly deny?: readonly string[];
  /** Settings that let every tool call run without asking. */
  readonly bypass?: boolean;
}

/**
 * What the permissions port sees of the host: its settings, holding permission rules and trusted routes in the host's
 * own shapes. The world writes them and reads the allow list and the routes back, so a case never learns those shapes.
 */
export interface PermissionsWorld {
  /** The host's settings holding these rules and nothing else of note. */
  readonly settings: (rules: WorldRules) => JsonRecord;
  /** The allow list the settings hold; undefined when they hold none. */
  readonly allowOf: (settings: JsonRecord) => readonly string[] | undefined;
  /** The host's settings with these trusted routes; with none given, settings that have no list of routes. */
  readonly routes: (lines?: readonly string[]) => JsonRecord;
  /** The trusted routes the settings hold, the host's own items among them; undefined when they hold no list. */
  readonly routesOf: (settings: JsonRecord) => readonly string[] | undefined;
  /**
   * Two of the person's own allow rules in the host's shape, one that approves a whole tool or every command and one
   * that approves a single command; undefined on a host whose own allow rules sit where teamrig never rewrites them.
   */
  readonly allowRules: { readonly wide: string; readonly exact: string } | undefined;
  /**
   * The host's settings holding one rule that stops or asks before `command` (a program and its subcommand) runs, in
   * the host's own shape; undefined only on a host that has no such rule, whose spec says why.
   */
  readonly blocking: ((command: string) => JsonRecord) | undefined;
}

export type PermissionsSubject = Subject<HostPermissions, PermissionsWorld>;
export type PermissionsCase = ContractCase<HostPermissions, PermissionsWorld, 'host'>;

const PLATFORMS: readonly NodeJS.Platform[] = ['linux', 'darwin', 'win32'];

/** Two rule sets no liar's fixed answer equals. */
const FIRST = { allow: ['Bash(ls)', 'Read(/work/**)'], deny: ['Read(~/.npmrc)'] } as const;
const SECOND = { allow: ['Bash(git status)'], deny: ['Read(//**/.env)', 'Bash(env)'] } as const;

const TAG = '[kit team] ';
const LINES = [`${TAG}pushes go to the team's own remote`, `${TAG}deploys run through the team's queue`] as const;
/** A route the person wrote by hand, and one of another team: both stay as they are. */
const HAND = 'Source control: git.example/acme';
const OTHER_TEAM = '[kit other] its own route';

function valueOf<T>(answer: PermissionsAnswer<T>, what: string): T {
  assert.ok(answer.ok, answer.ok ? '' : `${what} was refused: ${answer.problem}`);
  return answer.value;
}

/** The plan of a route change that must go through, with the settings it leaves: the plan's own, else the ones it was given. */
function planned(answer: PermissionsAnswer<TrustedRoutesPlan>, settings: JsonRecord, what: string): { readonly plan: TrustedRoutesPlan; readonly left: JsonRecord } {
  const plan = valueOf(answer, what);
  return { plan, left: plan.settings ?? settings };
}

/** The port's trusted routes: a host that declares them supported must have them. */
function routesOf(port: HostPermissions): HostTrustedRoutes {
  assert.ok(port.routes !== undefined, 'the port declares trusted routes but has none');
  return port.routes;
}

function tagged(routes: readonly string[] | undefined): readonly string[] {
  return (routes ?? []).filter((line) => line.startsWith(TAG));
}

function rulesOf(reading: PermissionsReading): { readonly allow: readonly string[] | undefined; readonly deny: readonly string[] } {
  return { allow: reading.allow.ok ? reading.allow.value : undefined, deny: reading.deny };
}

/** Text no host's rules file holds; the word in it stands for a credential a problem must never quote. */
const SECRET_WORD = 'hunter2-not-a-rule';
const FOREIGN_TEXT = `${SECRET_WORD} ((( [`;

const CASES: readonly PermissionsCase[] = [
  {
    id: 'permissions.document-round-trip',
    title: 'reads back the rules file it writes, refuses text that is not one without quoting it, and puts the file under the home',
    features: ['permissions.deny-lines'],
    run: ({ port, world }) => {
      const { document } = port;
      for (const rules of [FIRST, SECOND]) {
        const text = document.format(world.settings(rules));
        assert.deepEqual(rulesOf(port.read(valueOf(document.parse(text), 'the read of a written file'))), { allow: rules.allow, deny: rules.deny });
      }
      const foreign = document.parse(FOREIGN_TEXT);
      assert.equal(foreign.ok, false, 'text that is no rules file was read as one');
      assert.ok(!foreign.ok && !foreign.problem.includes(SECRET_WORD), 'the problem quotes the text');
      const [one, two] = ['/people/one', '/people/two'].map((home) => document.path(home));
      assert.ok(one !== undefined && two !== undefined && one !== two, 'two homes share a rules file');
      assert.notEqual(document.backupName.trim(), '', 'the backups have no name');
      assert.ok(document.backupExtension.startsWith('.'), `the backup extension reads ${JSON.stringify(document.backupExtension)}`);
    },
  },
  {
    id: 'permissions.reads-rules',
    title: 'reads the allow and deny rules the settings hold, and none from settings without them',
    features: ['permissions.deny-lines'],
    run: ({ port, world }) => {
      for (const rules of [FIRST, SECOND]) {
        assert.deepEqual(rulesOf(port.read(world.settings(rules))), { allow: rules.allow, deny: rules.deny });
      }
      assert.deepEqual(rulesOf(port.read(world.settings({}))), { allow: [], deny: [] });
    },
  },
  {
    id: 'permissions.names-bypass',
    title: 'names the setting that lets every tool call run without asking, and only when the settings hold it',
    features: ['permissions.deny-lines'],
    run: ({ port, world }) => {
      const bypass = port.read(world.settings({ ...FIRST, bypass: true })).bypass;
      assert.ok(bypass !== undefined && bypass.trim() !== '', `the bypass reads ${JSON.stringify(bypass)}`);
      assert.equal(port.read(world.settings(FIRST)).bypass, undefined);
    },
  },
  {
    id: 'permissions.allow-grammar',
    title: "reads the person's allow rules as a trim does: a wide rule wide, an exact one not, and the exact one kept as it reads",
    features: ['permissions.deny-lines'],
    run: ({ port, world }) => {
      const rules = world.allowRules;
      const grammar = port.allowGrammar;
      if (rules === undefined) {
        assert.equal(grammar, undefined, 'the port reads allow rules the host keeps where teamrig never rewrites them');
        return;
      }
      assert.ok(grammar !== undefined, "the port has no grammar for the person's allow rules");
      assert.equal(grammar.wide(rules.wide), true, 'a wide rule reads as exact');
      assert.equal(grammar.wide(rules.exact), false, 'an exact rule reads as wide');
      assert.equal(grammar.normal(grammar.normal(rules.exact)), grammar.normal(rules.exact), 'reading a rule twice changes it');
      for (const rule of [rules.wide, rules.exact]) {
        const named = grammar.toolClass(rule);
        assert.notEqual(named.trim(), '', 'a rule has no class');
        assert.ok(!named.includes('(') && !named.includes(' '), `the class ${JSON.stringify(named)} carries the rule's text`);
      }
    },
  },
  {
    id: 'permissions.writes-allow',
    title: 'puts a new allow list in place and keeps the deny rules as they were',
    features: ['permissions.deny-lines'],
    run: ({ port, world }) => {
      assert.notEqual(port.allowSetting.trim(), '', 'the allow setting has no name');
      assert.notEqual(port.denySetting.trim(), '', 'the deny setting has no name');
      const written = valueOf(port.writeAllow(world.settings(FIRST), SECOND.allow), 'the allow write');
      assert.deepEqual(world.allowOf(written), SECOND.allow);
      assert.deepEqual(rulesOf(port.read(written)), { allow: SECOND.allow, deny: FIRST.deny });
    },
  },
  {
    id: 'permissions.deny-lines-read-back',
    title: "gives each platform's credential deny lines once each, and reads them back from settings that hold them",
    features: ['permissions.deny-lines'],
    run: ({ port, world }) => {
      for (const platform of PLATFORMS) {
        const home = platform === 'win32' ? 'C:\\people\\sam' : '/people/sam';
        const lines = port.denyLines(platform, home);
        assert.ok(lines.length > 0, `${platform} has no deny line`);
        assert.equal(new Set(lines).size, lines.length, `${platform} names a line twice`);
        assert.deepEqual(port.read(world.settings({ deny: lines })).deny, lines, platform);
        const text = port.document.format(world.settings({ deny: lines }));
        assert.deepEqual(valueOf(port.denyRules.read(text), 'the deny rules read'), lines, `${platform}: doctor reads back the deny lines teamrig's own file holds`);
      }
      const places = port.denyRules.places('/people/one', '/work/app');
      assert.ok(places.length > 0, 'no place holds deny rules');
      assert.ok(places.some((place) => place.loads === 'always'), 'no place always loads, so no deny line can count as held');
      assert.notEqual(port.denyRules.addTo('/people/one').trim(), '', 'no file takes a missing deny line');
    },
  },
  {
    id: 'permissions.deny-lines-edit',
    title: "adds the missing deny lines after the person's own rules, changes nothing a second time, and takes out only those lines",
    features: ['permissions.deny-lines'],
    run: ({ port, world }) => {
      const { edit, read } = port.denyRules;
      // A host without an edit leaves the person `howToAdd`, which the case above holds to a file.
      if (edit === undefined) return;
      const lines = port.denyLines('linux', '/people/sam');
      const own = port.document.format(world.settings(SECOND));
      const ownRules = valueOf(read(own), 'the deny rules read');
      // Only the lines the person lacked are added, so only they are taken out again: one the person held stays.
      const missing = lines.filter((line) => !ownRules.includes(line));
      assert.ok(missing.length > 0, "the person's rules hold every deny line, so nothing is added");
      const added = valueOf(edit.add(own, lines), 'the deny add');
      const held = valueOf(read(added), 'the deny rules read');
      assert.deepEqual(held.slice(0, ownRules.length), ownRules, "the person's own deny rules moved or went");
      assert.deepEqual(lines.filter((line) => !held.includes(line)), [], 'an added deny line does not read back');
      assert.deepEqual(rulesOf(port.read(valueOf(port.document.parse(added), 'the added text'))).allow, SECOND.allow, "the person's allow rules changed");
      assert.deepEqual(edit.add(added, lines), { ok: true, value: added }, 'a second add changed the text');
      assert.deepEqual(valueOf(read(valueOf(edit.add(undefined, lines), 'the deny add to no file')), 'the created file read'), lines, 'a created file does not hold the lines');
      assert.deepEqual(valueOf(read(valueOf(edit.remove(added, missing), 'the deny remove')), 'the deny rules read'), ownRules, "a remove did not leave the person's own deny rules");
    },
  },
  {
    id: 'permissions.effective-deny-lines',
    title: 'reports a deny line in the first file once a later file re-allows it as missing, and keeps one a later file leaves denied',
    features: ['permissions.deny-lines'],
    run: ({ port, world }) => {
      const rules = port.denyRules;
      const effective = rules.effective;
      if (effective === undefined) {
        return;
      }
      const line = port.denyLines('linux', '/people/sam')[0];
      assert.ok(line !== undefined, 'the host has no deny line to check');
      const places = rules.places('/people/sam', '/work/app');
      const place = places.find((one) => one.loads === 'always') ?? places[0];
      assert.ok(place !== undefined, 'the host names no place to read deny rules from');
      const denyText = port.document.format(world.settings({ deny: [line] }));
      const allowText = port.document.format(world.settings({ allow: [line] }));
      const held = valueOf(effective([{ place, text: denyText }]), 'the effective deny lines of one file');
      assert.ok(held.includes(line), 'a deny line in the first file is not held');
      const overridden = valueOf(effective([{ place, text: denyText }, { place, text: allowText }]), 'the effective deny lines after a later allow');
      assert.ok(!overridden.includes(line), 'a deny line in the first file that a later file re-allows still counts as held');
    },
  },
  {
    id: 'permissions.left-out-allow-rules',
    title: 'names a rule an earlier overlapping deny would leave out, and names none when nothing overlaps',
    features: ['permissions.allow-sync'],
    run: ({ port, world }) => {
      const leftOut = port.leftOutAllowRules;
      if (leftOut === undefined) {
        return;
      }
      const denied = port.denyLines('linux', '/people/sam')[0];
      assert.ok(denied !== undefined, 'the host has no deny line to check');
      const named = leftOut(world.settings({ deny: [denied] }), [denied]);
      assert.ok(
        named.some((one) => one.rule === denied && one.reason.trim() !== ''),
        'a rule an earlier overlapping deny would leave out is not named',
      );
      const clear = leftOut(world.settings(FIRST), port.prefixAllowRules('kit list'));
      assert.deepEqual(clear, [], 'a rule nothing denies was named as left out');
    },
  },
  {
    id: 'permissions.words-prefix-allow',
    title: 'words its own allow rules for a command prefix, a different set for each prefix, and reads them back once written',
    features: ['permissions.allow-sync'],
    run: ({ port, world }) => {
      const first = port.prefixAllowRules('kit list');
      const second = port.prefixAllowRules('kit show');
      for (const rules of [first, second]) {
        assert.ok(rules.length > 0, 'a prefix has no allow rule');
        assert.equal(new Set(rules).size, rules.length, 'a prefix names a rule twice');
      }
      assert.deepEqual(first.filter((rule) => second.includes(rule)), [], 'two prefixes share a rule');
      const written = valueOf(port.writeAllow(world.settings(FIRST), [...FIRST.allow, ...first]), 'the allow write');
      assert.deepEqual(rulesOf(port.read(written)).allow, [...FIRST.allow, ...first]);
    },
  },
  {
    id: 'permissions.installs-routes',
    title: "puts the team's routes in where there were none, and a second install changes nothing",
    features: ['permissions.auto-mode-routes'],
    run: ({ port, world }) => {
      const routes = routesOf(port);
      assert.notEqual(routes.routesSetting.trim(), '', 'the routes setting has no name');
      const first = planned(routes.installRoutes(world.routes(), TAG, LINES), world.routes(), 'the install');
      assert.deepEqual(tagged(world.routesOf(first.left)), LINES);
      assert.deepEqual(tagged(first.plan.added), LINES);
      assert.equal(planned(routes.installRoutes(first.left, TAG, LINES), first.left, 'the second install').plan.settings, undefined, 'a second install plans a change');
    },
  },
  {
    id: 'permissions.keeps-other-routes',
    title: "leaves a hand route and another team's routes in through an install and an uninstall",
    features: ['permissions.auto-mode-routes'],
    run: ({ port, world }) => {
      const routes = routesOf(port);
      const before = world.routes([HAND, OTHER_TEAM]);
      const installed = planned(routes.installRoutes(before, TAG, LINES), before, 'the install');
      assert.deepEqual(world.routesOf(installed.left), [HAND, OTHER_TEAM, ...LINES]);
      const removed = planned(routes.uninstallRoutes(installed.left, TAG), installed.left, 'the uninstall');
      assert.deepEqual(world.routesOf(removed.left), [HAND, OTHER_TEAM]);
      assert.deepEqual(removed.plan.removed, LINES);
    },
  },
  {
    id: 'permissions.uninstall-leaves-none',
    title: "takes the team's routes out again, and leaves settings that never held them alone",
    features: ['permissions.auto-mode-routes'],
    run: ({ port, world }) => {
      const routes = routesOf(port);
      const installed = planned(routes.installRoutes(world.routes(), TAG, LINES), world.routes(), 'the install');
      assert.deepEqual(tagged(world.routesOf(installed.left)), LINES, 'the install left no route');
      assert.deepEqual(tagged(world.routesOf(planned(routes.uninstallRoutes(installed.left, TAG), installed.left, 'the uninstall').left)), []);
      for (const untouched of [world.routes(), world.routes([HAND])]) {
        assert.equal(planned(routes.uninstallRoutes(untouched, TAG), untouched, 'the uninstall').plan.settings, undefined, 'an uninstall changed settings the routes were never in');
      }
    },
  },
  {
    id: 'permissions.lists-block-rules',
    title: "lists each rule that stops a program's command with its setting, and none in settings without one or for another program",
    features: ['permissions.deny-lines'],
    run: ({ port, world }) => {
      const { blockRules } = port;
      const perFile = port.denyRules.blockRules;
      const fileRules = (settings: JsonRecord): readonly HostBlockRule[] => (perFile === undefined ? [] : valueOf(perFile(port.document.format(settings), 'kit'), 'the block rules read'));
      if (world.blocking === undefined) {
        assert.deepEqual(blockRules?.(world.settings(FIRST), 'kit') ?? [], [], 'the port lists block rules the host has no place for');
        assert.deepEqual(fileRules(world.settings(FIRST)), [], 'the deny rules list block rules the host has no place for');
        return;
      }
      if (perFile !== undefined) {
        assert.ok(fileRules(world.blocking('kit queue')).length > 0, "a rule on kit queue in the rules document's text is not listed");
        assert.deepEqual(fileRules(world.settings(FIRST)), [], 'a rules text with no rule on kit lists one');
        assert.deepEqual(fileRules(world.blocking('other queue')), [], "a rule on another program in a rules text is listed as kit's");
      }
      assert.ok(blockRules !== undefined, 'the port cannot list the rules that block a command');
      const listed = blockRules(world.blocking('kit queue'), 'kit');
      assert.ok(listed.length > 0, 'a rule on kit queue is not listed');
      for (const rule of listed) {
        assert.notEqual(rule.setting.trim(), '', 'a listed rule names no setting');
        assert.notEqual(rule.rule.trim(), '', 'a listed rule is empty');
      }
      assert.deepEqual(blockRules(world.settings(FIRST), 'kit'), [], 'settings with no rule on kit list one');
      assert.deepEqual(blockRules(world.blocking('other queue'), 'kit'), [], "a rule on another program is listed as kit's");
    },
  },
];

function listOf(settings: JsonRecord, key: string): readonly string[] | undefined {
  const list = settings[key];
  return isStringArray(list) ? list : undefined;
}

/** The liars' world: each list one field of the settings, the bypass a flag. */
const WORLD: PermissionsWorld = {
  settings: ({ allow, deny, bypass }) => ({
    ...(allow === undefined ? {} : { allow: [...allow] }),
    ...(deny === undefined ? {} : { deny: [...deny] }),
    ...(bypass === true ? { bypass: true } : {}),
  }),
  allowOf: (settings) => listOf(settings, 'allow'),
  routes: (lines) => (lines === undefined ? {} : { routes: [...lines] }),
  routesOf: (settings) => listOf(settings, 'routes'),
  allowRules: { wide: 'Tool', exact: 'Tool(x)' },
  blocking: (command) => ({ deny: [command] }),
};

const NAMES = { allowSetting: 'allow', denySetting: 'deny' } as const;
const ROUTES_SETTING = 'routes';

/** The liars' rules file: one fixed path, every text read as no settings, every record written as nothing. */
const LIAR_DOCUMENT: PermissionsDocument = {
  path: () => '/rules',
  backupName: 'rules',
  backupExtension: '.rules',
  parse: () => ({ ok: true, value: {} }),
  format: () => '',
};

/** The liars' deny rules: one rules file, read the same whatever its text says. */
function liarDenyRules(lines: readonly string[]): HostDenyRules {
  return {
    places: (userHome) => [{ kind: 'file', loads: 'always', path: `${userHome}/rules` }],
    unreadableDropsAll: false,
    read: () => ({ ok: true, value: lines }),
    addTo: (userHome) => `${userHome}/rules`,
    howToAdd: (file) => `add them to ${file}`,
  };
}

/** A liar that claims the port and does nothing: no rule is read, no deny line named, and no change goes in. */
export function nothingPermissions(): PermissionsSubject {
  const unchanged = (): PermissionsAnswer<TrustedRoutesPlan> => ({ ok: true, value: { settings: undefined, removed: [], added: [] } });
  return {
    world: WORLD,
    port: {
      ...NAMES,
      document: LIAR_DOCUMENT,
      read: () => ({ allow: { ok: true, value: [] }, deny: [], bypass: undefined }),
      denyLines: () => [],
      denyRules: liarDenyRules([]),
      writeAllow: (settings) => ({ ok: true, value: settings }),
      prefixAllowRules: () => [],
      allowGrammar: undefined,
      routes: { routesSetting: ROUTES_SETTING, installRoutes: unchanged, uninstallRoutes: unchanged },
      programPins: undefined,
      bypassFiles: undefined,
      blockRules: () => [],
    },
  };
}

/** A liar that says yes to all: every settings hold one fixed rule and a bypass, and every change goes through by writing empty settings. */
export function yesPermissions(): PermissionsSubject {
  const emptied = (): PermissionsAnswer<TrustedRoutesPlan> => ({ ok: true, value: { settings: {}, removed: [], added: [] } });
  return {
    world: WORLD,
    port: {
      ...NAMES,
      document: LIAR_DOCUMENT,
      read: () => ({ allow: { ok: true, value: ['rule'] }, deny: ['rule'], bypass: 'bypass' }),
      denyLines: () => ['rule'],
      denyRules: liarDenyRules(['rule']),
      writeAllow: () => ({ ok: true, value: {} }),
      prefixAllowRules: () => ['rule'],
      allowGrammar: { toolClass: () => 'rule', wide: () => true, normal: (rule) => rule, covering: () => [] },
      routes: { routesSetting: ROUTES_SETTING, installRoutes: emptied, uninstallRoutes: emptied },
      programPins: undefined,
      bypassFiles: undefined,
      blockRules: () => [{ setting: 'deny', rule: 'rule', effect: 'deny' }],
    },
  };
}

/** What every host's permissions port must do with the rules and trusted routes its settings hold. */
export const PERMISSIONS_CONTRACT = defineContract<HostPermissions, PermissionsWorld, 'host'>({
  port: 'permissions',
  side: 'host',
  cases: CASES,
  liars: [nothingPermissions, yesPermissions],
});

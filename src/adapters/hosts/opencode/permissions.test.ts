import { posix, win32 } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PERMISSIONS_CONTRACT } from '../../../conformance/index.ts';
import { isRecord, type Env, type HostDenyEdit, type HostRulesPlace, type JsonRecord } from '../../../plugin-api/index.ts';
import { hostPaths } from './paths.ts';
import { opencodePermissions, patternsOverlap, permissionFormatFor } from './permissions.ts';
import { opencodePermissionsWorld } from '../../../testing/opencode-permissions-world.ts';

const HOME = '/people/sam';
const PROJECT = '/work/app';
const NO_FILES = (): string | undefined => undefined;
const permissions = opencodePermissions({ env: {}, platform: 'linux' }, hostPaths({}, 'linux'), NO_FILES);

function permissionsWith(
  files: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = 'linux',
  env: Env = {},
): ReturnType<typeof opencodePermissions> {
  return opencodePermissions({ env, platform }, hostPaths(env, platform), (file) => files[file]);
}

const PLATFORMS = ['linux', 'win32'] as const;

function configFilesOf(platform: NodeJS.Platform): { readonly home: string; readonly json: string; readonly jsonc: string } {
  const path = platform === 'win32' ? win32 : posix;
  const home = platform === 'win32' ? 'C:\\people\\sam' : '/people/sam';
  const folder = hostPaths({}, platform).home(home);
  return { home, json: path.join(folder, 'opencode.json'), jsonc: path.join(folder, 'opencode.jsonc') };
}

function valueOf<T>(answer: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string }, what: string): T {
  assert.ok(answer.ok, answer.ok ? '' : `${what}: ${answer.problem}`);
  return answer.value;
}

function readBack(text: string): JsonRecord {
  const parsed = permissions.document.parse(text);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.problem);
  if (!parsed.ok) throw new Error('unreachable');
  return parsed.value;
}

describe('OpenCode permissions reading and writing the legacy permission object', () => {
  it('reads legacy bare actions and pattern maps as allow and deny rules in file order', () => {
    const reading = permissions.read({
      permission: {
        bash: 'ask',
        read: { '*.env': 'deny', '/work/**': 'allow' },
        task: { helper: 'allow' },
        execute: 'deny',
      },
      permissions: [{ action: 'shell', resource: 'rm *', effect: 'deny' }, { action: 'read', resource: '*.key', effect: 'deny' }],
    });
    assert.deepEqual(reading.allow, { ok: true, value: ['read(/work/**)', 'task(helper)'] });
    assert.deepEqual(reading.deny, ['read(*.env)', 'execute(*)', 'bash(rm *)', 'read(*.key)']);
    assert.equal(reading.bypass, undefined);
    assert.equal(permissions.read({ permission: 'allow' }).bypass, 'permission is allow');
    assert.deepEqual(permissions.read({ permission: [] }).allow, { ok: false, problem: 'permission is not an object' });
    assert.deepEqual(permissions.read({}), { allow: { ok: true, value: [] }, deny: [], bypass: undefined });
    assert.deepEqual(permissions.read({ permission: { bash: { '*': 'nope' } } }).allow, { ok: true, value: [] });
    assert.deepEqual(permissions.read({ permissions: 'nope' }).deny, []);
  });

  it('writes allow rules into permission, keeps the person\'s order, comments, trailing commas and rules, and removes stale allows', () => {
    const text = `// person's config
{
  "model": "openai/grok-4",
  "permission": {
    // bash rules stay as written
    "bash": { "git status": "allow", "rm *": "deny" },
    "read": { "*.env": "deny", "/work/**": "allow" },
  },
}
`;
    const settings = readBack(text);
    const written = permissions.writeAllow(settings, ['bash(git status)', 'bash(teamrig list *)', 'bash(teamrig queue *)', 'read(/work/**)']);
    const next = valueOf(written, 'writeAllow');
    const formatted = permissions.document.format(next);
    assert.ok(formatted.includes("// person's config"));
    assert.ok(formatted.includes('// bash rules stay as written'));
    assert.ok(formatted.includes('"model": "openai/grok-4"'));
    assert.ok(formatted.includes('"rm *": "deny"'));
    assert.ok(formatted.includes('"*.env": "deny"'));
    const reread = readBack(formatted);
    assert.deepEqual(permissions.read(reread), {
      allow: { ok: true, value: ['bash(git status)', 'bash(teamrig list *)', 'bash(teamrig queue *)', 'read(/work/**)'] },
      deny: ['bash(rm *)', 'read(*.env)'],
      bypass: undefined,
    });
    const permission = reread['permission'];
    assert.ok(isRecord(permission));
    const bash = isRecord(permission) ? permission['bash'] : undefined;
    assert.ok(isRecord(bash));
    const keys = isRecord(bash) ? Object.keys(bash) : [];
    assert.ok(keys.indexOf('teamrig list *') < keys.indexOf('rm *'), 'a new allow sits before the person deny');
  });

  it('converts a bare deny to a pattern map with the new allow before it, and a bare ask with the new allow after it', () => {
    const deny = valueOf(permissions.writeAllow({ permission: { bash: 'deny' } }, ['bash(teamrig list *)']), 'bare deny');
    assert.deepEqual(deny, { permission: { bash: { 'teamrig list *': 'allow', '*': 'deny' } } });
    const ask = valueOf(permissions.writeAllow({ permission: { bash: 'ask' } }, ['bash(teamrig list *)']), 'bare ask');
    assert.deepEqual(ask, { permission: { bash: { '*': 'ask', 'teamrig list *': 'allow' } } });
    const removed = valueOf(permissions.writeAllow({ permission: { bash: { '*': 'allow' } } }, []), 'removed allow');
    assert.deepEqual(removed, { permission: {} });
  });

  it('refuses malformed settings and unparseable rules, and keeps a new tool after the existing ones', () => {
    for (const bad of [
      { permission: [] },
      { permission: 'ask' },
      { permission: { bash: 7 } },
      { permission: { bash: { '*': 'maybe' } } },
      { permission: { bash: [1] } },
    ]) {
      const answer = permissions.writeAllow(bad, []);
      assert.equal(answer.ok, false);
    }
    assert.deepEqual(permissions.writeAllow({}, ['not a rule']), { ok: false, problem: 'an allow rule is not in the form tool(resource)' });
    const added = valueOf(permissions.writeAllow({ theme: 'dark' }, ['bash(teamrig list *)', 'read(/work/**)', 'bash(teamrig status *)']), 'new tools');
    assert.deepEqual(added, { theme: 'dark', permission: { bash: { 'teamrig list *': 'allow', 'teamrig status *': 'allow' }, read: { '/work/**': 'allow' } } });
  });

  it('places a new allow before a person\'s wildcard deny in another key instead of after it', () => {
    const wildcard = valueOf(permissions.writeAllow({ permission: { '*': 'deny' } }, ['bash(teamrig list *)']), 'wildcard deny');
    const permission = wildcard['permission'];
    assert.ok(isRecord(permission));
    assert.deepEqual(Object.keys(permission), ['bash', '*']);
    assert.deepEqual(permission, { bash: { 'teamrig list *': 'allow' }, '*': 'deny' });
    const pattern = valueOf(permissions.writeAllow({ permission: { '*': { '*.env': 'deny' } } }, ['read(/work/**)']), 'wildcard pattern deny');
    const patternPermission = pattern['permission'];
    assert.ok(isRecord(patternPermission));
    assert.deepEqual(Object.keys(patternPermission), ['read', '*']);
  });

  it('places a new bash allow before a person\'s shell deny, since shell is an alias of bash', () => {
    const written = valueOf(permissions.writeAllow({ permission: { shell: 'deny' } }, ['bash(teamrig list *)']), 'shell deny');
    assert.deepEqual(written, { permission: { bash: { 'teamrig list *': 'allow' }, shell: 'deny' } });
    const ordered = permissions.read(written);
    assert.deepEqual(ordered.deny, ['bash(*)']);
    const skills = valueOf(permissions.writeAllow({ permission: { shell: { 'rm *': 'deny' } } }, ['bash(rm *)']), 'shell pattern deny');
    const skillsPermission = skills['permission'];
    assert.ok(isRecord(skillsPermission));
    assert.equal(Object.keys(skillsPermission)[0], 'bash');
    assert.equal(ordered.allow.ok, true);
  });

  it('keeps a new allow at the end when no earlier deny overlaps it', () => {
    const written = valueOf(permissions.writeAllow({ permission: { read: { '*.key': 'deny' } } }, ['bash(teamrig list *)']), 'unrelated deny');
    assert.deepEqual(written, { permission: { read: { '*.key': 'deny' }, bash: { 'teamrig list *': 'allow' } } });
  });

  it('leaves an allow out of an existing key after an earlier wildcard deny, naming it and never reordering the keys', () => {
    const settings = { permission: { '*': 'deny', bash: { ls: 'allow' } } };
    const written = valueOf(permissions.writeAllow(settings, ['bash(ls)', 'bash(teamrig list *)']), 'wildcard deny before bash');
    assert.deepEqual(written, { permission: { '*': 'deny', bash: { ls: 'allow' } } });
    assert.deepEqual(Object.keys(isRecord(written['permission']) ? written['permission'] : {}), ['*', 'bash']);
    const leftOut = permissions.leftOutAllowRules?.(settings, ['bash(ls)', 'bash(teamrig list *)']) ?? [];
    assert.deepEqual(leftOut.map((one) => one.rule), ['bash(teamrig list *)']);
    assert.match(leftOut[0]?.reason ?? '', /"\*".*"\*"/u);
    assert.match(leftOut[0]?.reason ?? '', /last matching rule/u);
  });

  it('leaves an allow out of an existing bash key after an earlier shell alias deny, naming the alias', () => {
    const settings = { permission: { shell: { 'teamrig *': 'deny' }, bash: { ls: 'allow' } } };
    const written = valueOf(permissions.writeAllow(settings, ['bash(ls)', 'bash(teamrig list *)']), 'shell deny before bash');
    assert.deepEqual(written, { permission: { shell: { 'teamrig *': 'deny' }, bash: { ls: 'allow' } } });
    assert.deepEqual(Object.keys(isRecord(written['permission']) ? written['permission'] : {}), ['shell', 'bash']);
    const leftOut = permissions.leftOutAllowRules?.(settings, ['bash(ls)', 'bash(teamrig list *)']) ?? [];
    assert.deepEqual(leftOut.map((one) => one.rule), ['bash(teamrig list *)']);
    assert.match(leftOut[0]?.reason ?? '', /"shell"/u);
    assert.match(leftOut[0]?.reason ?? '', /"teamrig \*"/u);
  });

  it('still puts an allow into an existing key after an earlier deny that does not overlap it', () => {
    const settings = { permission: { read: { '*.key': 'deny' }, bash: { ls: 'allow' } } };
    const written = valueOf(permissions.writeAllow(settings, ['bash(ls)', 'bash(teamrig list *)']), 'non-overlapping earlier deny');
    assert.deepEqual(written, { permission: { read: { '*.key': 'deny' }, bash: { ls: 'allow', 'teamrig list *': 'allow' } } });
    assert.deepEqual(permissions.leftOutAllowRules?.(settings, ['bash(ls)', 'bash(teamrig list *)']), []);
    const alias = { permission: { shell: { 'git push *': 'deny' }, bash: { ls: 'allow' } } };
    const kept = valueOf(permissions.writeAllow(alias, ['bash(ls)', 'bash(teamrig list *)']), 'non-overlapping shell deny');
    assert.deepEqual(kept, { permission: { shell: { 'git push *': 'deny' }, bash: { ls: 'allow', 'teamrig list *': 'allow' } } });
  });

  it('leaves out an allow the existing key itself denies for the same resource', () => {
    const settings = { permission: { bash: { '*': 'deny' } } };
    const written = valueOf(permissions.writeAllow(settings, ['bash(*)']), 'same key deny');
    assert.deepEqual(written, { permission: { bash: { '*': 'deny' } } });
    assert.deepEqual(permissions.leftOutAllowRules?.(settings, ['bash(*)']), [
      { rule: 'bash(*)', reason: 'the permission key "bash" already denies "*"' },
    ]);
  });

  it('formats a record without source text as plain JSON, and refuses text that is not a JSON object without quoting it', () => {
    assert.equal(permissions.document.format({ permission: { bash: { '*': 'deny' } } }), '{\n  "permission": {\n    "bash": {\n      "*": "deny"\n    }\n  }\n}\n');
    const bad = permissions.document.parse('{ "permission": "hunter2-secret" ');
    assert.equal(bad.ok, false);
    assert.ok(!JSON.stringify(bad).includes('hunter2-secret'));
    assert.equal(permissions.document.path(HOME), '/people/sam/.config/opencode/opencode.json');
    assert.equal(permissions.document.backupName, 'opencode-settings');
    assert.equal(permissions.document.backupExtension, '.json');
    assert.deepEqual(permissions.document.parse('\ufeff{"permission":{"bash":"deny"}}').ok, true);
  });

  it('names its settings, words prefix rules, and reads its allow grammar', () => {
    assert.equal(permissions.allowSetting, 'permission allow rules');
    assert.equal(permissions.denySetting, 'permission deny rule');
    assert.deepEqual(permissions.prefixAllowRules('teamrig list'), ['bash(teamrig list *)']);
    const grammar = permissions.allowGrammar;
    assert.ok(grammar !== undefined);
    assert.equal(grammar.wide('bash(*)'), true);
    assert.equal(grammar.wide('bash(teamrig list *)'), true);
    assert.equal(grammar.wide('bash(git status)'), false);
    assert.equal(grammar.wide('not a rule'), true);
    assert.equal(grammar.toolClass('read(*.env)'), 'read');
    assert.equal(grammar.toolClass('shell(*)'), 'bash');
    assert.equal(grammar.toolClass('not a rule'), 'unreadable');
    assert.equal(grammar.normal(' bash(git status) '), 'bash(git status)');
    assert.equal(grammar.normal('not a rule'), 'not a rule');
    assert.deepEqual(grammar.covering('bash(git status)'), []);
    assert.equal(permissions.routes, undefined);
    assert.equal(permissions.programPins, undefined);
    assert.equal(permissions.bypassFiles, undefined);
    assert.equal(permissionFormatFor({ major: 2, minor: 5 }), 'legacy');
  });
});

describe('OpenCode deny lines and their rule places', () => {
  it('gives unique deny lines for each platform, including execute, and reads them back from legacy settings', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      const home = platform === 'win32' ? 'C:\\people\\sam' : '/people/sam';
      const lines = permissions.denyLines(platform, home);
      assert.ok(lines.length > 0);
      assert.equal(new Set(lines).size, lines.length);
      assert.ok(lines.includes('execute(*)'));
      const text = permissions.document.format(opencodePermissionsWorld.settings({ deny: lines }));
      assert.deepEqual(valueOf(permissions.denyRules.read(text), 'deny read'), lines);
    }
    assert.notEqual(permissions.denyLines('win32', HOME).find((line) => line.includes('hosts.yml')), permissions.denyLines('linux', HOME).find((line) => line.includes('hosts.yml')));
  });

  it('places the global config, each project ancestor direct and .opencode, then the system config in load order', () => {
    const places = permissions.denyRules.places(HOME, '/work/app');
    const paths = places.flatMap((place) => (place.kind === 'file' ? [place.path] : []));
    assert.ok(places.every((place) => place.loads === 'always'));
    assert.deepEqual(paths.slice(0, 2), ['/people/sam/.config/opencode/opencode.json', '/people/sam/.config/opencode/opencode.jsonc']);
    assert.ok(paths.indexOf('/work/opencode.json') < paths.indexOf('/work/app/opencode.json'));
    assert.ok(paths.indexOf('/work/app/opencode.json') < paths.indexOf('/.opencode/opencode.json'));
    assert.ok(paths.indexOf('/.opencode/opencode.json') < paths.indexOf('/work/app/.opencode/opencode.json'));
    assert.equal(paths[paths.length - 1], '/etc/opencode/opencode.jsonc');
    const windows = opencodePermissions({ env: { ProgramData: 'D:\\ProgramData' }, platform: 'win32' }, hostPaths({}, 'win32'));
    const winPaths = windows.denyRules.places('D:\\home\\ada', 'D:\\work\\app').flatMap((place) => (place.kind === 'file' ? [place.path] : []));
    assert.ok(winPaths.includes('D:\\home\\ada\\.config\\opencode\\opencode.json'));
    assert.equal(winPaths[winPaths.length - 1], 'D:\\ProgramData\\opencode\\opencode.jsonc');
    const darwin = opencodePermissions({ env: {}, platform: 'darwin' }, hostPaths({}, 'darwin'));
    const darwinPaths = darwin.denyRules.places('/u', '/w').flatMap((place) => (place.kind === 'file' ? [place.path] : []));
    assert.ok(darwinPaths.includes('/Library/Application Support/opencode/opencode.json'));
    const fallback = opencodePermissions({ env: {}, platform: 'win32' }, hostPaths({}, 'win32'));
    const fallbackPaths = fallback.denyRules.places('C:\\u', 'C:\\w').flatMap((place) => (place.kind === 'file' ? [place.path] : []));
    assert.ok(fallbackPaths.includes('C:\\ProgramData\\opencode\\opencode.json'));
    const explicit = opencodePermissions({ env: { OPENCODE_CONFIG: '/work/custom.json' }, platform: 'linux' }, hostPaths({}, 'linux'));
    const explicitPaths = explicit.denyRules.places(HOME, '/work/app').flatMap((place) => (place.kind === 'file' ? [place.path] : []));
    assert.ok(explicitPaths.includes('/work/custom.json'));
    assert.ok(explicitPaths.indexOf('/work/custom.json') < explicitPaths.indexOf('/work/app/opencode.json'));
    const inline = opencodePermissions({ env: { OPENCODE_CONFIG_CONTENT: '{"permission":{"read":{"*":"allow"}}}' }, platform: 'linux' }, hostPaths({}, 'linux'));
    assert.equal(inline.denyRules.places(HOME, '/work/app').flatMap((place) => (place.kind === 'file' ? [place.path] : [])).includes('OPENCODE_CONFIG_CONTENT'), false);
  });

  it('counts only legacy top-level deny lines that a later rule does not override, ignoring a v2-only deny, a later allow or an agent allow', () => {
    const denyText = '{"permission":{"read":{"*.env":"deny"}}}';
    const allowText = '{"permission":{"read":{"*.env":"allow"}}}';
    const narrowAllow = '{"permission":{"read":{"/work/app/.env":"allow"}}}';
    const otherAction = '{"permission":{"edit":{"*.env":"allow"}}}';
    const agentAllow = '{"permission":{"read":{"*.env":"deny"}},"agents":{"helper":{"permission":{"read":{"*":"allow"}}}}}';
    const v2Only = '{"permissions":[{"action":"read","resource":"*.env","effect":"deny"}]}';
    const place = { kind: 'file', loads: 'always', path: '/rules' } as const;
    assert.deepEqual(valueOf(permissions.denyRules.effective?.([{ place, text: denyText }]) ?? { ok: false, problem: 'none' }, 'single'), ['read(*.env)']);
    assert.deepEqual(valueOf(permissions.denyRules.effective?.([{ place, text: denyText }, { place, text: allowText }]) ?? { ok: false, problem: 'none' }, 'override'), []);
    assert.deepEqual(valueOf(permissions.denyRules.effective?.([{ place, text: denyText }, { place, text: narrowAllow }]) ?? { ok: false, problem: 'none' }, 'narrow override'), []);
    assert.deepEqual(valueOf(permissions.denyRules.effective?.([{ place, text: denyText }, { place, text: otherAction }]) ?? { ok: false, problem: 'none' }, 'other action'), ['read(*.env)']);
    assert.deepEqual(valueOf(permissions.denyRules.effective?.([{ place, text: agentAllow }]) ?? { ok: false, problem: 'none' }, 'agent override'), []);
    assert.deepEqual(valueOf(permissions.denyRules.effective?.([{ place, text: v2Only }]) ?? { ok: false, problem: 'none' }, 'v2 ignored'), []);
    assert.deepEqual(permissions.denyRules.effective?.([{ place, text: '{ bad' }]), { ok: false, problem: 'not a JSON object' });
    assert.deepEqual(permissions.denyRules.effective?.([]), { ok: true, value: [] });
    const deniedTwice = '{"permission":{"read":{"*.env":"deny"}},"agents":{"helper":{"permission":{"read":{"/tmp/*.key":"ask"}}}}}';
    assert.deepEqual(valueOf(permissions.denyRules.effective?.([{ place, text: denyText }, { place, text: deniedTwice }]) ?? { ok: false, problem: 'none' }, 'duplicate'), ['read(*.env)']);
  });

  it('knows when two wildcard patterns can match one resource', () => {
    assert.equal(patternsOverlap('*.env', '*.env'), true);
    assert.equal(patternsOverlap('*', '*.env'), true);
    assert.equal(patternsOverlap('/work/*/.env', '*.env'), true);
    assert.equal(patternsOverlap('*.env', '*.key'), false);
    assert.equal(patternsOverlap('git status *', 'git status'), true);
    assert.equal(patternsOverlap('git status *', 'git push *'), false);
    assert.equal(patternsOverlap('?', 'a'), true);
    assert.equal(patternsOverlap('a?c', 'ab?'), true);
    assert.equal(patternsOverlap('ab', 'a'), false);
    assert.equal(patternsOverlap('a*', '*b'), true);
  });

  it('reads both opencode.json and opencode.jsonc in load order, so the later file overrides an earlier rule', () => {
    const deny = '{"permission":{"read":{"*.env":"deny"}}}';
    const allow = '{"permission":{"read":{"*.env":"allow"}}}';
    for (const platform of PLATFORMS) {
      const { json, jsonc } = configFilesOf(platform);
      const jsonPlace: HostRulesPlace = { kind: 'file', loads: 'always', path: json };
      const jsoncPlace: HostRulesPlace = { kind: 'file', loads: 'always', path: jsonc };
      const effective = permissionsWith({}, platform).denyRules.effective;
      assert.ok(effective !== undefined);
      assert.deepEqual(
        valueOf(effective([{ place: jsonPlace, text: deny }, { place: jsoncPlace, text: allow }]), 'jsonc allow overrides json deny'),
        [],
        platform,
      );
      assert.deepEqual(
        valueOf(effective([{ place: jsonPlace, text: allow }, { place: jsoncPlace, text: deny }]), 'jsonc deny holds after json allow'),
        ['read(*.env)'],
        platform,
      );
      assert.deepEqual(
        valueOf(effective([{ place: jsonPlace, text: deny }, { place: jsoncPlace, text: deny }]), 'both deny once'),
        ['read(*.env)'],
        platform,
      );
    }
  });

  it('tells the person why a v2-only deny is missing, where the block goes last, and how denying execute changes the agent', () => {
    const file = '/people/sam/.config/opencode/opencode.json';
    const add = permissions.denyRules.howToAdd(file, ['read(*.env)', 'execute(*)']);
    assert.ok(add.includes(file));
    assert.ok(add.includes('2.5.1'));
    assert.ok(add.includes('ignores the permissions list'));
    assert.ok(add.includes('scope that loads last'));
    assert.ok(add.includes('agent rule'));
    assert.ok(add.includes('Code Mode'));
    assert.ok(add.includes('removes Code Mode'));
    assert.ok(add.includes('"execute":{"*":"deny"}'));
    const secretsOnly = permissions.denyRules.howToAdd(file, ['read(*.env)']);
    assert.ok(!secretsOnly.includes('Code Mode'));
    assert.equal(permissions.denyRules.addTo(HOME), `${HOME}/.config/opencode/opencode.jsonc`);
    assert.equal(permissions.denyRules.unreadableDropsAll, false);
  });

  it('lists legacy shell rules that deny or ask before a program, from settings and from a file', () => {
    const settings = {
      permission: {
        bash: { 'teamrig merge *': 'deny', 'teamrig list *': 'allow', 'teamrig queue *': 'ask', '*': 'deny', 'git *': 'deny' },
        read: { '*': 'deny' },
        shell: { 'teamrig merge': 'ask' },
      },
    };
    const listed = permissions.blockRules?.(settings, 'teamrig') ?? [];
    assert.deepEqual(listed.map((rule) => `${rule.effect} ${rule.setting}: ${rule.rule}`), [
      'deny permission.bash: bash(teamrig merge *)',
      'ask permission.bash: bash(teamrig queue *)',
      'deny permission.bash: bash(*)',
      'ask permission.shell: bash(teamrig merge)',
    ]);
    const perFile = permissions.denyRules.blockRules;
    assert.ok(perFile !== undefined);
    const text = permissions.document.format(settings);
    assert.deepEqual(valueOf(perFile(text, 'teamrig'), 'block rules'), listed);
    assert.deepEqual(perFile('{ bad', 'teamrig'), { ok: false, problem: 'not a JSON object' });
    assert.deepEqual(permissions.blockRules?.({ permission: [] }, 'teamrig') ?? [], []);
  });
});

describe('OpenCode deny line edit in the legacy permission object', () => {
  const edit = permissions.denyRules.edit;
  if (edit === undefined) throw new Error('OpenCode has no deny edit');
  const lines = ['read(*.env)', 'bash(env *)', 'execute(*)'];
  const place = { kind: 'file', loads: 'always', path: '/people/sam/.config/opencode/opencode.json' } as const;

  function effectiveOf(text: string): readonly string[] {
    return valueOf(permissions.denyRules.effective?.([{ place, text }]) ?? { ok: false, problem: 'no effective reader' }, 'effective');
  }

  it('creates a new file whose legacy permission object reads back every line as a deny', () => {
    const created = valueOf(edit.add(undefined, [...lines, 'read(*.env)']), 'create');
    assert.deepEqual(permissions.read(readBack(created)).deny, lines);
    assert.deepEqual(valueOf(permissions.denyRules.read(created), 'read'), lines);
  });

  it('leaves a string-valued read or edit key as an object after add then remove, with the same rules', () => {
    for (const tool of ['read', 'edit'] as const) {
      const text = `// person's config\n{\n  "permission": {\n    "${tool}": "allow"\n  }\n}\n`;
      const added: string = valueOf(edit.add(text, [`${tool}(*.env)`]), `${tool} add`);
      const addedPermission = readBack(added)['permission'];
      assert.ok(isRecord(addedPermission), tool);
      assert.deepEqual(addedPermission[tool], { '*': 'allow', '*.env': 'deny' }, tool);
      const removed: string = valueOf(edit.remove(added, [`${tool}(*.env)`]), `${tool} remove`);
      const removedSettings = readBack(removed);
      assert.deepEqual(removedSettings, { permission: { [tool]: { '*': 'allow' } } }, tool);
      assert.deepEqual(permissions.read(removedSettings), permissions.read(readBack(text)), tool);
    }
  });

  it('round-trips a read or edit key that already was an object byte for byte', () => {
    for (const tool of ['read', 'edit'] as const) {
      const text = `// person's config\n{\n  "permission": {\n    "${tool}": { "*": "allow" }\n  }\n}\n`;
      const added: string = valueOf(edit.add(text, [`${tool}(*.env)`]), `${tool} add`);
      const addedPermission = readBack(added)['permission'];
      assert.ok(isRecord(addedPermission), tool);
      assert.deepEqual(addedPermission[tool], { '*': 'allow', '*.env': 'deny' }, tool);
      assert.equal(valueOf(edit.remove(added, [`${tool}(*.env)`]), `${tool} remove`), text, tool);
    }
  });

  it("adds after the person's own allow, keeps keys, order and comments, is idempotent, and removes back byte for byte when every key was already an object", () => {
    const text = `// person's config
{
  "model": "openai/grok-4",
  "permission": {
    // my own rules stay
    "read": { "/work/**": "allow", }, // read rules
    "bash": { "*": "allow" },
  },
}
`;
    const added = valueOf(edit.add(text, lines), 'add');
    for (const comment of ["// person's config", '// my own rules stay', '// read rules']) {
      assert.ok(added.includes(comment), comment);
    }
    const settings = readBack(added);
    const permission = settings['permission'];
    assert.ok(isRecord(permission));
    assert.deepEqual(Object.keys(permission), ['read', 'bash', 'execute']);
    assert.deepEqual(Object.keys(isRecord(permission['read']) ? permission['read'] : {}), ['/work/**', '*.env']);
    assert.deepEqual(Object.keys(isRecord(permission['bash']) ? permission['bash'] : {}), ['*', 'env *']);
    assert.deepEqual(effectiveOf(added), lines);
    assert.deepEqual(edit.add(added, lines), { ok: true, value: added });
    assert.equal(valueOf(edit.remove(added, lines), 'remove'), text);
  });

  it('adds a deny into an existing alias key and keeps that key as the person wrote it', () => {
    const text = '{"permission":{"shell":{"*":"allow"}}}';
    const added = valueOf(edit.add(text, ['bash(env *)']), 'alias add');
    const settings = readBack(added);
    const permission = settings['permission'];
    assert.ok(isRecord(permission));
    assert.deepEqual(Object.keys(permission), ['shell']);
    assert.deepEqual(permission['shell'], { '*': 'allow', 'env *': 'deny' });
    assert.deepEqual(effectiveOf(added), ['bash(env *)']);
    assert.equal(valueOf(edit.remove(added, ['bash(env *)']), 'alias remove'), text);

    const bareText = '{"permission":{"bash":"allow"}}';
    const bareAdded = valueOf(edit.add(bareText, ['bash(env *)']), 'bare alias add');
    const barePermission = readBack(bareAdded)['permission'];
    assert.ok(isRecord(barePermission));
    assert.deepEqual(Object.keys(barePermission), ['bash', 'shell']);
    assert.equal(barePermission['bash'], 'allow');
    assert.deepEqual(effectiveOf(bareAdded), ['bash(env *)']);
    assert.equal(valueOf(edit.remove(bareAdded, ['bash(env *)']), 'bare alias remove'), bareText);
  });

  it('adds new tool keys after a wildcard allow, and a later wildcard allow gets an unused alias key', () => {
    const afterWildcard = valueOf(edit.add('{"permission":{"*":"allow"}}', ['read(*.env)', 'bash(env *)']), 'wildcard');
    const settings = readBack(afterWildcard);
    assert.ok(isRecord(settings['permission']));
    assert.deepEqual(Object.keys(settings['permission']), ['*', 'read', 'bash']);
    assert.deepEqual(effectiveOf(afterWildcard), ['read(*.env)', 'bash(env *)']);
    assert.equal(valueOf(edit.remove(afterWildcard, ['read(*.env)', 'bash(env *)']), 'wildcard remove'), '{"permission":{"*":"allow"}}');

    const text = '{"permission":{"bash":{"*":"allow"},"*":"allow"}}';
    const aliased = valueOf(edit.add(text, ['bash(env *)']), 'alias after wildcard');
    const aliasSettings = readBack(aliased);
    const aliasPermission = aliasSettings['permission'];
    assert.ok(isRecord(aliasPermission));
    assert.deepEqual(Object.keys(aliasPermission), ['bash', '*', 'shell']);
    assert.deepEqual(aliasPermission['shell'], { 'env *': 'deny' });
    assert.deepEqual(effectiveOf(aliased), ['bash(env *)']);
    assert.equal(valueOf(edit.remove(aliased, ['bash(env *)']), 'alias after wildcard remove'), text);
  });

  it("re-adds a deny a person's own later allow overrides in an unused alias key, leaving the person's rule and order", () => {
    const text = '{"permission":{"bash":{"env *":"deny","*":"allow"}}}';
    const added = valueOf(edit.add(text, ['bash(env *)']), 'overridden add');
    const settings = readBack(added);
    const permission = settings['permission'];
    assert.ok(isRecord(permission));
    assert.deepEqual(Object.keys(permission), ['bash', 'shell']);
    assert.deepEqual(permission['bash'], { 'env *': 'deny', '*': 'allow' });
    assert.deepEqual(permission['shell'], { 'env *': 'deny' });
    assert.deepEqual(effectiveOf(added), ['bash(env *)']);
    assert.equal(valueOf(edit.remove(added, ['bash(env *)']), 'overridden remove'), text);
  });

  it('refuses a deny it cannot place without overriding a rule or keeping the person keys in order', () => {
    const allowed = edit.add('{"permission":{"read":{"*.env":"allow"}}}', ['read(*.env)']);
    assert.equal(allowed.ok, false);
    assert.match(allowed.ok ? '' : allowed.problem, /read/u);
    const overridden = edit.add('{"permission":{"read":{"*.env":"deny","*":"allow"}}}', ['read(*.env)']);
    assert.equal(overridden.ok, false);
    assert.match(overridden.ok ? '' : overridden.problem, /read/u);
  });

  it('refuses malformed files and lines without quoting the text, and leaves a file without the lines unchanged', () => {
    assert.equal(edit.add('{ "token": "hunter2-secret"', ['read(*.env)']).ok, false);
    const badFile = edit.add('{ "token": "hunter2-secret"', ['read(*.env)']);
    assert.ok(!JSON.stringify(badFile).includes('hunter2-secret'));
    assert.equal(edit.add('{"permission":[]}', ['read(*.env)']).ok, false);
    assert.deepEqual(edit.add('{}', ['not a rule']), { ok: false, problem: 'a deny line is not in the form tool(resource)' });
    const added = edit.add('{}', lines);
    assert.equal(added.ok, true);
    assert.deepEqual(
      added.ok ? permissions.read(readBack(added.value)) : undefined,
      { allow: { ok: true, value: [] }, deny: lines, bypass: undefined },
    );
    const text = '{\n  "permission": {\n    "read": { "*.env": "deny" }\n  }\n}\n';
    assert.deepEqual(edit.remove(text, ['bash(env *)']), { ok: true, value: text });
    assert.deepEqual(edit.remove('{ bad', ['read(*.env)']), edit.add('{ bad', ['read(*.env)']));
  });
});

describe('OpenCode deny edit target across opencode.json and opencode.jsonc', () => {
  const lines = ['read(*.env)', 'bash(env *)'];
  function editOf(port: ReturnType<typeof opencodePermissions>): HostDenyEdit {
    const edit = port.denyRules.edit;
    if (edit === undefined) throw new Error('OpenCode has no deny edit');
    return edit;
  }

  it('edits opencode.json when only it holds a permission object, leaving opencode.jsonc alone', () => {
    for (const platform of PLATFORMS) {
      const { home, json, jsonc } = configFilesOf(platform);
      const files: Record<string, string> = {
        [json]: '{"permission":{"read":{"*":"allow"}}}\n',
        [jsonc]: '{"theme":"dark"}\n',
      };
      const port = permissionsWith(files, platform);
      assert.equal(port.denyRules.addTo(home), json, platform);
      const added = valueOf(editOf(port).add(files[json] ?? '', lines), 'add to json');
      const permission = readBack(added)['permission'];
      assert.ok(isRecord(permission) && isRecord(permission['read']), platform);
      assert.equal(permission['read']['*.env'], 'deny', platform);
      assert.deepEqual(readBack(files[jsonc] ?? ''), { theme: 'dark' }, platform);
    }
  });

  it('edits opencode.jsonc when only it holds a permission object, leaving opencode.json alone', () => {
    for (const platform of PLATFORMS) {
      const { home, json, jsonc } = configFilesOf(platform);
      const files: Record<string, string> = {
        [json]: '{"theme":"dark"}\n',
        [jsonc]: '{"permission":{"read":{"*":"allow"}}}\n',
      };
      const port = permissionsWith(files, platform);
      assert.equal(port.denyRules.addTo(home), jsonc, platform);
      const added = valueOf(editOf(port).add(files[jsonc] ?? '', lines), 'add to jsonc');
      const permission = readBack(added)['permission'];
      assert.ok(isRecord(permission) && isRecord(permission['read']), platform);
      assert.equal(permission['read']['*.env'], 'deny', platform);
      assert.deepEqual(readBack(files[json] ?? ''), { theme: 'dark' }, platform);
    }
  });

  it('edits opencode.jsonc when both files exist and neither holds a permission object, never creating a second one', () => {
    for (const platform of PLATFORMS) {
      const { home, json, jsonc } = configFilesOf(platform);
      const files: Record<string, string> = {
        [json]: '{"theme":"dark"}\n',
        [jsonc]: '{"model":"probe"}\n',
      };
      const port = permissionsWith(files, platform);
      assert.equal(port.denyRules.addTo(home), jsonc, platform);
      const added = valueOf(editOf(port).add(files[jsonc] ?? '', lines), 'add to last read jsonc');
      const permission = readBack(added)['permission'];
      assert.ok(isRecord(permission) && isRecord(permission['read']), platform);
      assert.equal(permission['read']['*.env'], 'deny', platform);
      assert.deepEqual(readBack(files[json] ?? ''), { theme: 'dark' }, platform);
    }
  });

  it('edits opencode.json when it is the only config file present with no permission object', () => {
    for (const platform of PLATFORMS) {
      const { home, json, jsonc } = configFilesOf(platform);
      const files: Record<string, string> = { [json]: '{"theme":"dark"}\n' };
      const port = permissionsWith(files, platform);
      assert.equal(port.denyRules.addTo(home), json, platform);
      const added = valueOf(editOf(port).add(files[json] ?? '', lines), 'add to only json');
      const permission = readBack(added)['permission'];
      assert.ok(isRecord(permission) && isRecord(permission['read']), platform);
      assert.equal(permission['read']['*.env'], 'deny', platform);
      assert.equal(files[jsonc], undefined, platform);
    }
  });

  it('edits opencode.jsonc when it is the only config file present with no permission object', () => {
    for (const platform of PLATFORMS) {
      const { home, jsonc } = configFilesOf(platform);
      const files: Record<string, string> = { [jsonc]: '{"model":"probe"}\n' };
      const port = permissionsWith(files, platform);
      assert.equal(port.denyRules.addTo(home), jsonc, platform);
      const added = valueOf(editOf(port).add(files[jsonc] ?? '', lines), 'add to only jsonc');
      const permission = readBack(added)['permission'];
      assert.ok(isRecord(permission) && isRecord(permission['read']), platform);
      assert.equal(permission['read']['*.env'], 'deny', platform);
    }
  });

  it('creates opencode.jsonc when neither file exists, never a second file', () => {
    for (const platform of PLATFORMS) {
      const { home, jsonc } = configFilesOf(platform);
      const port = permissionsWith({}, platform);
      assert.equal(port.denyRules.addTo(home), jsonc, platform);
      const created = valueOf(editOf(port).add(undefined, lines), 'create jsonc');
      const permission = readBack(created)['permission'];
      assert.ok(isRecord(permission) && isRecord(permission['read']) && isRecord(permission['bash']), platform);
      assert.equal(permission['read']['*.env'], 'deny', platform);
      assert.equal(permission['bash']['env *'], 'deny', platform);
    }
  });

  it('refuses both add and remove when both files hold a permission object, naming both files', () => {
    for (const platform of PLATFORMS) {
      const { home, json, jsonc } = configFilesOf(platform);
      const files: Record<string, string> = {
        [json]: '{"permission":{"read":{"*.env":"deny"}}}\n',
        [jsonc]: '{"permission":{"read":{"*":"allow"}}}\n',
      };
      const port = permissionsWith(files, platform);
      const file = port.denyRules.addTo(home);
      const edit = editOf(port);
      const text = files[file] ?? '';
      const added = edit.add(text, lines);
      assert.equal(added.ok, false, platform);
      if (added.ok) throw new Error('the edit added a deny line although both files hold a permission object');
      assert.ok(added.problem.includes(json) && added.problem.includes(jsonc), `${platform}: ${added.problem}`);
      assert.match(added.problem, /keep your permission object in one/u);
      const removed = edit.remove(text, ['bash(env *)']);
      assert.equal(removed.ok, false, platform);
      if (removed.ok) throw new Error('the edit removed a deny line although both files hold a permission object');
      assert.ok(removed.problem.includes(json) && removed.problem.includes(jsonc), `${platform}: ${removed.problem}`);
    }
  });
});

describe('opencodePermissions conformance', () => {
  for (const one of PERMISSIONS_CONTRACT.cases.filter((c) => c.id !== 'permissions.names-bypass' && !c.features.includes('permissions.auto-mode-routes'))) {
    it(one.title, () => one.run({ port: permissions, world: opencodePermissionsWorld }));
  }
});

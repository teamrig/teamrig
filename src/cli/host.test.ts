import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SHORT_ENV_NAMES } from '../adapters/terminals/protocol/spawn.ts';
import { loadShippedHosts, type HostSource } from '../composition/host-ports.ts';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import { isUnsupported, unsupported, type HostPorts } from '../ports/host/index.ts';
import type { SecretGuardConfig } from '../config/types.ts';
import { CREDENTIAL_VARIABLES } from '../core/child-env.ts';
import { takenSecretEnv } from '../core/secret-env.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { DEFAULT_SECRET_PATHS } from '../secret-guard/paths.ts';
import { secretRulesOf } from '../secret-guard/rules.ts';
import { codexUserHooks } from '../adapters/hosts/codex-cli/user-hooks.ts';
import { codexPluginSkills } from '../adapters/hosts/codex-cli/plugin-skills.ts';
import { antigravityPluginSkills } from '../adapters/hosts/antigravity-cli/plugin-skills.ts';
import { bareHost } from '../testing/bare-host.ts';
import { HOOKS_ONLY_HOST, hostCalled, hostNaming, hostReadingLines, hostRunning, hostStarting, NO_PATHS_HOST, SHIPPED_HOST, SHIPPED_REPO_GLOBS, shippedHost, UNKNOWN_PLACES_HOST } from '../testing/host.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { quietWorld } from '../testing/quiet-world.ts';
import { shippedModels } from '../testing/shipped-models.ts';
import { shippedSteps } from '../testing/shipped-steps.ts';
import { join } from 'node:path';
import {
  childEnvOf,
  builtInToolsOf,
  contextSourceIfTold,
  hookCallVariablesOf,
  hooksOf,
  hostHomeIfKnown,
  hostHomeOf,
  hostNameIfKnown,
  hostNameOf,
  recordHostNameOf,
  reliedVariablesOf,
  UNNAMED_HOST,
  hostOf,
  hostPortsById,
  identityOf,
  launcherIfTold,
  launcherOf,
  launchHostFrom,
  launchHostOf,
  leadLaunchFrom,
  leadLaunchOf,
  modelsIfKnown,
  NO_TRANSCRIPTS_FOLDER,
  pathsIfKnown,
  pathsOf,
  hookFilePlacesOf,
  repoGlobsOf,
  hostSecretFilesOf,
  sessionCommandLinesOf,
  sessionProcessCheckOf,
  sessionVariablesOf,
  skillFolderPlacesOf,
  stepsIfKnown,
  stepsOf,
  teamInstructionNamesOf,
  sessionTranscriptsIfKnown,
  sessionTranscriptsOf,
  skillOfIfTold,
  toolCallIfShaped,
  transcriptsIfKept,
  transcriptsOf,
  turnFailureOf,
  usageIfMetered,
  usageOf,
} from './host.ts';
import { RefusedError } from './runtime.ts';
import { neededVariablesOf } from './secret-env.ts';

/** One bare host, kept so a case can tell the very ports it handed in from a copy. */
const BARE: HostPorts = bareHost();
const bare: HostSource = () => BARE;
const OUTPUT_ONLY = { input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnsplit: 0, cacheRead: 0, output: 2 };
const USER_HOME = join('/', 'people', 'sam');

describe('hostOf', () => {
  it('builds the ports from the environment and platform of the run it is asked for', () => {
    const seen: Parameters<HostSource>[0][] = [];
    const host: HostSource = (given) => {
      seen.push(given);
      return BARE;
    };
    assert.equal(hostOf({ host, env: { RUN: 'one' }, platform: 'win32' }), BARE);
    assert.deepEqual(seen, [{ env: { RUN: 'one' }, platform: 'win32' }]);
  });

  it('gives a spec in the quiet world the shipped host, its transcript reader and usage meter filled', () => {
    const world = quietWorld();
    const { transcripts, usage } = hostOf({ host: world.host, env: {}, platform: world.platform });
    assert.equal(isUnsupported(transcripts), false);
    assert.deepEqual(!isUnsupported(transcripts) && transcripts.entry('not a transcript line'), { kind: 'unread', reason: 'damaged' });
    assert.equal(isUnsupported(usage), false);
  });
});

describe('hooksOf', () => {
  it('gives the bridge of the host the run is in', () => {
    const world = quietWorld();
    const hooks = hooksOf({ host: world.host, env: {}, platform: world.platform });
    assert.equal(hooks.parse('{"prompt":"hello"}')?.prompt, 'hello');
  });

  it('refuses with the reason of a host that calls no hook', () => {
    assert.throws(() => hooksOf({ host: bare, env: {}, platform: 'linux' }), (error) => error instanceof RefusedError && error.message === 'no hook is called');
  });
});

describe('turnFailureOf', () => {
  it("gives the host's own class, and unnamed for a host that sorts no error or calls no hook", () => {
    const world = quietWorld();
    const run = { host: world.host, env: {}, platform: world.platform };
    assert.equal(turnFailureOf(run, 'server_error'), 'transient');
    const { turnFailureOf: _sorts, ...hooks } = hooksOf(run);
    const sortsNone: HostSource = () => ({ ...bareHost(), hooks });
    assert.equal(turnFailureOf({ ...run, host: sortsNone }, 'server_error'), 'unnamed');
    assert.equal(turnFailureOf({ ...run, host: bare }, 'server_error'), 'unnamed');
  });
});

describe('builtInToolsOf', () => {
  it("gives the host's own tool names, and none for a host that names none or calls no hook", () => {
    const world = quietWorld();
    const run = { host: world.host, env: {}, platform: world.platform };
    assert.ok(builtInToolsOf(run).has('Bash'));
    const { builtInTools: _names, ...hooks } = hooksOf(run);
    const namesNone: HostSource = () => ({ ...bareHost(), hooks });
    assert.equal(builtInToolsOf({ ...run, host: namesNone }).size, 0);
    assert.equal(builtInToolsOf({ ...run, host: bare }).size, 0);
  });
});

describe('transcriptsIfKept', () => {
  it('gives the reader of a host that has one, and nothing for a host that keeps no transcript', () => {
    const world = quietWorld();
    assert.deepEqual(transcriptsIfKept({ host: world.host, env: {}, platform: world.platform })?.entry('not a transcript line'), { kind: 'unread', reason: 'damaged' });
    assert.equal(transcriptsIfKept({ host: bare, env: {}, platform: 'linux' }), undefined);
  });
});

describe('toolCallIfShaped', () => {
  it('gives the shape of a host that reads its calls, and nothing for a host that reads none', () => {
    const world = quietWorld();
    assert.equal(toolCallIfShaped({ host: world.host, env: {}, platform: world.platform })?.normalize('Edit', { file_path: '/a.md' }).kind, 'edit');
    assert.equal(toolCallIfShaped({ host: bare, env: {}, platform: 'linux' }), undefined);
  });
});

describe('skillOfIfTold', () => {
  it("gives the host's skill of a file, and nothing for a host that tells no skill folder", () => {
    const world = quietWorld();
    assert.equal(skillOfIfTold({ host: world.host, env: {}, platform: 'linux' })?.('/repo/.claude/skills/web-deploy/SKILL.md'), 'web-deploy');
    assert.equal(skillOfIfTold({ host: bare, env: {}, platform: 'linux' }), undefined);
  });
});

describe('stepsIfKnown', () => {
  it('gives the steps of a host that names them, and nothing for a host that names none', () => {
    const world = quietWorld();
    assert.equal(stepsIfKnown({ host: world.host, env: {}, platform: world.platform })?.exit, shippedSteps().exit);
    assert.equal(stepsIfKnown({ host: bare, env: {}, platform: 'linux' }), undefined);
  });
});

describe('modelsIfKnown', () => {
  it('gives the models of a host that knows them, and nothing for a host that knows none', () => {
    const world = quietWorld();
    const known = modelsIfKnown({ host: world.host, env: {}, platform: world.platform });
    assert.equal(known?.defaultName, shippedModels().defaultName);
    assert.equal(modelsIfKnown({ host: bare, env: {}, platform: 'linux' }), undefined);
  });
});

describe('leadLaunchOf', () => {
  it("gives the host's lead default, and nothing on a host that knows no models", () => {
    const world = quietWorld();
    const { model, effort } = shippedModels().leadDefault;
    assert.deepEqual(leadLaunchOf({ host: world.host, env: {}, platform: world.platform }), { model, effort });
    assert.deepEqual(leadLaunchOf({ host: bare, env: {}, platform: 'linux' }), {});
  });

  it("keeps the model but drops an effort that is no level on teamrig's scale", () => {
    const models = { ...shippedModels(), leadDefault: { model: 'model-one', effort: 'turbo' } };
    assert.deepEqual(leadLaunchFrom(models), { model: 'model-one' });
  });
});

describe('launchHostOf', () => {
  it("gives the host's lead default and its check of a model name", () => {
    const world = quietWorld();
    const host = launchHostOf({ host: world.host, env: {}, platform: world.platform });
    assert.deepEqual(host.leadDefault, leadLaunchFrom(shippedModels()));
    assert.equal(host.modelProblem('gpt-5'), shippedModels().problemOf('gpt-5'));
    assert.notEqual(host.modelProblem('gpt-5'), undefined);
    assert.equal(host.modelProblem('opus'), undefined);
  });

  it('takes any model name and gives no lead default on a host that knows no models', () => {
    const host = launchHostOf({ host: bare, env: {}, platform: 'linux' });
    assert.deepEqual(host.leadDefault, {});
    assert.equal(host.modelProblem('gpt-5'), undefined);
    assert.deepEqual(launchHostFrom(undefined).leadDefault, {});
  });
});

describe('transcriptsOf', () => {
  it('gives the reader of a host that has one', () => {
    const world = quietWorld();
    assert.deepEqual(transcriptsOf({ host: world.host, env: {}, platform: world.platform }).entry('not a transcript line'), { kind: 'unread', reason: 'damaged' });
  });

  it('refuses with the reason of a host that keeps no transcript', () => {
    assert.throws(
      () => transcriptsOf({ host: bare, env: {}, platform: 'linux' }),
      (error) => error instanceof RefusedError && error.message === 'no transcript is kept',
    );
  });
});

describe('usageIfMetered', () => {
  it('gives the meter of a host that has one, and nothing for a host whose calls cannot be priced', () => {
    const world = quietWorld();
    const meter = usageIfMetered({ host: world.host, env: {}, platform: world.platform });
    assert.equal(meter?.ofCall(OUTPUT_ONLY), 2 * (meter?.weights.output ?? Number.NaN));
    assert.equal(usageIfMetered({ host: bare, env: {}, platform: 'linux' }), undefined);
  });
});

describe('contextSourceIfTold', () => {
  it('gives the reader and the meter of a host that has both', () => {
    const world = quietWorld();
    const source = contextSourceIfTold({ host: world.host, env: {}, platform: world.platform });
    assert.deepEqual(source?.reader.entry('not a transcript line'), { kind: 'unread', reason: 'damaged' });
    assert.equal(source?.usage.contextReading({ ...OUTPUT_ONLY, input: 3, cacheRead: 4 }), 7);
  });

  it('gives nothing for a host lacking the reader or the meter', () => {
    const shipped = hostOf({ host: quietWorld().host, env: {}, platform: 'linux' });
    const noMeter: HostSource = () => ({ ...shipped, usage: BARE.usage });
    const noReader: HostSource = () => ({ ...shipped, transcripts: BARE.transcripts });
    assert.equal(contextSourceIfTold({ host: noMeter, env: {}, platform: 'linux' }), undefined);
    assert.equal(contextSourceIfTold({ host: noReader, env: {}, platform: 'linux' }), undefined);
  });
});

describe('usageOf', () => {
  it('gives the meter of a host that has one', () => {
    const world = quietWorld();
    const meter = usageOf({ host: world.host, env: {}, platform: world.platform });
    assert.equal(meter.ofCall(OUTPUT_ONLY), 2 * meter.weights.output);
  });

  it('refuses with the reason of a host whose calls cannot be priced', () => {
    assert.throws(
      () => usageOf({ host: bare, env: {}, platform: 'linux' }),
      (error) => error instanceof RefusedError && error.message === 'no call is priced',
    );
  });
});

describe('pathsIfKnown', () => {
  it('gives the paths of a host that tells them, built from the environment of the run, and nothing for a host that tells none', () => {
    const world = quietWorld();
    const moved = { CLAUDE_CODE_TMPDIR: join('/', 'scratch') };
    assert.equal(pathsIfKnown({ host: world.host, env: moved, platform: world.platform })?.scratchpads(join('/', 'tmp')), join('/', 'scratch', 'claude', '*', '*', 'scratchpad'));
    assert.equal(pathsIfKnown({ host: bare, env: moved, platform: 'linux' }), undefined);
  });
});

describe('pathsOf', () => {
  it('gives the paths of a host that tells them, built from the environment of the run', () => {
    const world = quietWorld();
    const moved = { CLAUDE_CONFIG_DIR: join('/', 'cfg') };
    assert.equal(pathsOf({ host: world.host, env: moved, platform: world.platform }).userSettings(USER_HOME), join('/', 'cfg', 'settings.json'));
  });

  it('refuses with the reason of a host whose folders are not known', () => {
    assert.throws(
      () => pathsOf({ host: bare, env: {}, platform: 'linux' }),
      (error) => error instanceof RefusedError && error.message === 'no folder of the host is known',
    );
  });
});

/**
 * The secret files the shipped host adapters name: the lines the guard's defaults held before the hosts told their
 * own, then the login in a folder named like Claude Code's own.
 */
const SHIPPED_SECRET_FILES = ['~/.claude/.credentials.json', '~/.claude/history.jsonl', '**/.claude/settings.local.json', '**/.claude*/.credentials.json'];

/**
 * The guard's default globs as they stood when it named the hosts' files itself, copied and not computed: under any
 * host the defaults with the hosts' files must still hold every one of them.
 */
const DEFAULTS_BEFORE_THE_PORT = [
  '**/.env',
  '**/.env.*',
  '!**/.env.example',
  '!**/.env.sample',
  '~/.npmrc',
  '~/.ssh/**',
  '!~/.ssh/*.pub',
  '~/.aws/credentials',
  '**/.kube/config',
  '~/.docker/config.json',
  '**/.git-credentials',
  '~/.config/gh/hosts.yml',
  '~/AppData/Roaming/GitHub CLI/hosts.yml',
  '~/.claude/.credentials.json',
  '~/.claude/history.jsonl',
  '**/.claude/settings.local.json',
  '~/.bash_history',
  '~/.zsh_history',
  '**/PSReadLine/*_history.txt',
  '**/*.pem',
  '**/*.key',
  '**/*.p12',
  '**/*.pfx',
  '**/*.jks',
  '**/*.keystore',
  '**/id_rsa',
  '**/id_ecdsa',
  '**/id_ed25519',
  '**/*.tfstate',
  '**/*.tfstate.backup',
];

/** A host that names secret files of its own, one of them a shipped host's too. */
const OWN_FILES_HOST: HostSource = () => ({ ...BARE, secrets: { secretFiles: () => ['~/.agent/login.json', '~/.claude/history.jsonl'] } });

/** The shipped host, telling none of its secret files: every other port is the shipped one. */
const NO_SECRETS_HOST: HostSource = (given) => ({ ...SHIPPED_HOST(given), secrets: unsupported('no secret file of the host is known') });

/** The hosts a run may work in: the shipped one, ones telling none of their secret files, and one naming files of its own. */
const RUNNING_HOSTS: readonly (readonly [string, HostSource])[] = [
  ['the shipped host', SHIPPED_HOST],
  ['a host with no port filled', bare],
  ['the shipped host telling no secret file', NO_SECRETS_HOST],
  ['a host with hooks only', HOOKS_ONLY_HOST],
  ['a host naming its own files', OWN_FILES_HOST],
];

describe('hostPortsById', () => {
  const OWN: HostPorts = bareHost();
  const OTHER: HostPorts = bareHost();
  const own: HostSource = () => OWN;
  const env = { HOME: USER_HOME };

  it("gives the run's own host by its shipped id, from the run's source", () => {
    const runtime = { host: own, shippedHosts: { mine: shippedHost(own), other: shippedHost(() => OTHER) }, env, platform: 'linux' as const };
    assert.equal(hostPortsById(runtime, 'mine'), OWN);
  });

  it('gives another shipped host its own ports, built from the environment and platform of the run', () => {
    const seen: Array<Parameters<HostSource>[0]> = [];
    const other: HostSource = (given) => {
      seen.push(given);
      return OTHER;
    };
    const runtime = { host: own, shippedHosts: { mine: shippedHost(own), other: shippedHost(other) }, env, platform: 'win32' as const };
    // shippedHost reads its source once to build the entry; only the call hostPortsById makes is checked here.
    const before = seen.length;
    assert.equal(hostPortsById(runtime, 'other'), OTHER);
    assert.deepEqual(seen.slice(before), [{ env, platform: 'win32' }]);
  });

  it('reads a run on a host teamrig does not ship as the default host, its own sessions included', () => {
    const runtime = { host: own, shippedHosts: { other: shippedHost(() => OTHER) }, env, platform: 'linux' as const };
    assert.equal(hostPortsById(runtime, DEFAULT_HOST), OWN);
  });

  it('gives nothing for an id teamrig ships no adapter for', () => {
    const runtime = { host: own, shippedHosts: { mine: shippedHost(own) }, env, platform: 'linux' as const };
    assert.equal(hostPortsById(runtime, 'unknown-host'), undefined);
  });
});

describe('repoGlobsOf', () => {
  it("gives the shipped host's declared repository globs (T3448)", () => {
    assert.deepEqual(repoGlobsOf(quietWorld()), SHIPPED_REPO_GLOBS);
  });

  it('gives every shipped host its declaration names, each glob once, even from a host whose folders are not known', () => {
    const shippedHosts = {
      shipped: shippedHost(SHIPPED_HOST, SHIPPED_REPO_GLOBS),
      'no-paths': shippedHost(NO_PATHS_HOST, ['AGENT.md', '**/.claude/**']),
      bare: shippedHost(bare),
    };
    assert.deepEqual(repoGlobsOf({ shippedHosts }), [...SHIPPED_REPO_GLOBS, 'AGENT.md']);
    assert.deepEqual(repoGlobsOf({ shippedHosts: {} }), []);
  });
});

describe('teamInstructionNamesOf', () => {
  const project = join('/', 'work', 'app');
  /** A host reading AGENTS.md, CLAUDE.md as the shipped host does, a file below a folder, and one joined with `\`. */
  const AGENTS_HOST: HostSource = (given) => {
    const shippedPaths = SHIPPED_HOST(given).paths;
    if (isUnsupported(shippedPaths)) throw new Error(shippedPaths.notice);
    return {
      ...SHIPPED_HOST(given),
      paths: { ...shippedPaths, folderInstructions: (folder) => [join(folder, 'AGENTS.md'), join(folder, 'CLAUDE.md'), join(folder, '.agents', 'RULES.md'), `${folder}\\GEMINI.md`] },
    };
  };
  const shippedHosts = { shipped: shippedHost(SHIPPED_HOST), agents: shippedHost(AGENTS_HOST), 'no-paths': shippedHost(NO_PATHS_HOST) };
  const runtime = { shippedHosts, env: {}, platform: 'linux' as const, cwd: project };

  it("gives the plain names the listed hosts read in a folder, in the team's order, each once, leaving out the asking host and files below a folder (T5577)", () => {
    assert.deepEqual(teamInstructionNamesOf(runtime, ['agents', 'shipped', 'no-paths'], 'other'), ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'CLAUDE.local.md']);
    assert.deepEqual(teamInstructionNamesOf(runtime, ['shipped', 'agents'], 'agents'), ['CLAUDE.md', 'CLAUDE.local.md']);
  });

  it('reads every shipped host when the team lists none, and gives nothing for a host unknown or whose folders are not known', () => {
    assert.deepEqual(teamInstructionNamesOf(runtime, undefined, 'shipped'), ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']);
    assert.deepEqual(teamInstructionNamesOf(runtime, ['no-paths', 'missing'], undefined), []);
  });
});

describe('hostSecretFilesOf', () => {
  it('gives the secret guard the files of every shipped host, whatever host the run works in', () => {
    const { shippedHosts, platform } = quietWorld();
    for (const [name, host] of RUNNING_HOSTS.slice(0, 4)) {
      assert.deepEqual(hostSecretFilesOf({ host, shippedHosts, env: {}, platform }).secretFiles(), SHIPPED_SECRET_FILES, name);
    }
  });

  it('adds the files the running host names after the shipped ones, each glob once', () => {
    const { shippedHosts, platform } = quietWorld();
    assert.deepEqual(hostSecretFilesOf({ host: OWN_FILES_HOST, shippedHosts, env: {}, platform }).secretFiles(), [...SHIPPED_SECRET_FILES, '~/.agent/login.json']);
    assert.deepEqual(hostSecretFilesOf({ host: OWN_FILES_HOST, shippedHosts: {}, env: {}, platform }).secretFiles(), ['~/.agent/login.json', '~/.claude/history.jsonl']);
    assert.deepEqual(hostSecretFilesOf({ host: bare, shippedHosts: { bare: shippedHost(bare), 'no-secrets': shippedHost(NO_SECRETS_HOST) }, env: {}, platform }).secretFiles(), []);
  });

  it('gives the files every host counts only where a word names them outright, the running one after the shipped ones, each glob once (T4870)', () => {
    const { shippedHosts, platform } = quietWorld();
    const naming: HostSource = () => ({ ...BARE, secrets: { secretFiles: () => [], namedFiles: () => ['**/login.json', '**/.credentials.json'] } });
    for (const [name, host] of RUNNING_HOSTS.slice(0, 4)) {
      assert.deepEqual(hostSecretFilesOf({ host, shippedHosts, env: {}, platform }).namedFiles?.(), ['**/.credentials.json'], name);
    }
    assert.deepEqual(hostSecretFilesOf({ host: naming, shippedHosts, env: {}, platform }).namedFiles?.(), ['**/.credentials.json', '**/login.json']);
    assert.deepEqual(hostSecretFilesOf({ host: OWN_FILES_HOST, shippedHosts: {}, env: {}, platform }).namedFiles?.(), [], 'a host that names none');
  });

  it("gives the files a shipped host keeps in a folder the run's environment moves, under a host telling none of its secret files too", () => {
    const { shippedHosts } = quietWorld();
    const env = { CLAUDE_CONFIG_DIR: '/cfg' };
    for (const [name, host] of RUNNING_HOSTS.slice(0, 4)) {
      assert.deepEqual(hostSecretFilesOf({ host, shippedHosts, env, platform: 'linux' }).secretFiles(), [...SHIPPED_SECRET_FILES, '/cfg/.credentials.json', '/cfg/history.jsonl'], name);
    }
  });

  it('builds each host from the environment and platform of the run', () => {
    const seen: Parameters<HostSource>[0][] = [];
    const watching: HostSource = (given) => {
      seen.push(given);
      return BARE;
    };
    hostSecretFilesOf({ host: watching, shippedHosts: { watching: { name: 'Some CLI', ports: watching, sessionVariables: { marks: [], identity: [] }, repoGlobs: [] } }, env: { RUN: 'one' }, platform: 'darwin' });
    assert.deepEqual(seen, [
      { env: { RUN: 'one' }, platform: 'darwin' },
      { env: { RUN: 'one' }, platform: 'darwin' },
    ]);
  });

  it('keeps every default the guard had before the hosts told their own files, under each host', () => {
    const { shippedHosts, platform } = quietWorld();
    const config: SecretGuardConfig = { secretReads: 'deny', writes: 'deny', paths: [], envNames: [], commands: [], redact: true, fixtureSkip: true };
    for (const [name, host] of RUNNING_HOSTS) {
      const files = hostSecretFilesOf({ host, shippedHosts, env: {}, platform });
      const globs = new Set([...DEFAULT_SECRET_PATHS, ...files.secretFiles()]);
      assert.deepEqual(DEFAULTS_BEFORE_THE_PORT.filter((glob) => !globs.has(glob)), [], name);
      const { paths } = secretRulesOf(config, '/u', 'linux', files);
      for (const path of ['/u/.claude/.credentials.json', '/u/.claude/history.jsonl', '/r/.claude/settings.local.json', '/r/.env', '/u/.ssh/id_ed25519']) {
        assert.equal(paths.listed(path), true, `${name}: ${path}`);
      }
    }
  });
});

describe('hookFilePlacesOf', () => {
  const codex: HostSource = (given) => ({ ...BARE, userHooks: codexUserHooks(given.env, given.platform) });
  const shippedHosts = { codex: shippedHost(codex) };

  it("gives one place per folder of a shipped host's hooks and config files, naming the host once", () => {
    assert.deepEqual(hookFilePlacesOf({ host: codex, shippedHosts, env: {}, platform: 'linux', userHome: '/srv/u' }), [
      {
        folder: '/srv/u/.codex',
        entries: ['hooks.json', 'config.toml'],
        suffixes: ['.config.toml'],
        what: 'the hook files of codex',
        writer: '`teamrig setup hooks` writes them',
      },
    ]);
  });

  it("keeps a config file set's folder as its own place when no other file is in it", () => {
    const moved: HostSource = (given) => {
      const userHooks = codexUserHooks(given.env, given.platform);
      return {
        ...BARE,
        userHooks: { ...userHooks, configFileSets: (userHooks.configFileSets ?? []).map((set) => ({ ...set, folder: () => '/srv/profiles' })) },
      };
    };
    const places = hookFilePlacesOf({ host: moved, shippedHosts: { codex: shippedHost(moved) }, env: {}, platform: 'linux', userHome: '/srv/u' });
    assert.deepEqual(
      places.map(({ folder, entries, suffixes }) => ({ folder, entries, suffixes })),
      [
        { folder: '/srv/u/.codex', entries: ['hooks.json', 'config.toml'], suffixes: undefined },
        { folder: '/srv/profiles', entries: [], suffixes: ['.config.toml'] },
      ],
    );
  });

  it("follows the folder the run's environment moves the host to, in the platform's own spelling", () => {
    const [place] = hookFilePlacesOf({ host: bare, shippedHosts, env: { CODEX_HOME: 'D:\\codex' }, platform: 'win32', userHome: 'C:\\u' });
    assert.equal(place?.folder, 'D:\\codex');
    assert.equal(hookFilePlacesOf({ host: bare, shippedHosts, env: {}, platform: 'win32', userHome: 'C:\\u' })[0]?.folder, 'C:\\u\\.codex');
  });

  it('gives none for hosts that keep no hooks file of the person', () => {
    assert.deepEqual(hookFilePlacesOf({ host: bare, shippedHosts: { bare: shippedHost(bare) }, env: {}, platform: 'linux', userHome: '/srv/u' }), []);
  });
});

describe('skillFolderPlacesOf', () => {
  const codex: HostSource = (given) => ({ ...BARE, pluginSkills: codexPluginSkills(given.env, given.platform) });
  const antigravity: HostSource = (given) => ({ ...BARE, pluginSkills: antigravityPluginSkills(given.platform) });

  it("keeps a shipped host's teamrig skills folder as an entry of the folder it is in, leaving the person's own skills beside it open", () => {
    assert.deepEqual(skillFolderPlacesOf({ host: bare, shippedHosts: { codex: shippedHost(codex) }, env: {}, platform: 'linux', userHome: '/srv/u' }), [
      {
        folder: '/srv/u/.codex/skills',
        entries: ['teamrig'],
        what: "teamrig's skills for codex",
        writer: '`teamrig setup skills` writes them',
      },
    ]);
  });

  it('keeps the marker files a host needs beside its skills folder in the same place, one place per folder', () => {
    assert.deepEqual(skillFolderPlacesOf({ host: bare, shippedHosts: { antigravity: shippedHost(antigravity) }, env: {}, platform: 'linux', userHome: '/srv/u' }), [
      {
        folder: '/srv/u/.gemini/config/plugins/teamrig',
        entries: ['skills', 'plugin.json'],
        what: "teamrig's skills for antigravity-cli",
        writer: '`teamrig setup skills` writes them',
      },
    ]);
  });

  it("follows the folder the run's environment moves the host to, in the platform's own spelling", () => {
    const shippedHosts = { codex: shippedHost(codex) };
    assert.equal(skillFolderPlacesOf({ host: bare, shippedHosts, env: { CODEX_HOME: 'D:\\codex' }, platform: 'win32', userHome: 'C:\\u' })[0]?.folder, 'D:\\codex\\skills');
    assert.equal(skillFolderPlacesOf({ host: bare, shippedHosts, env: {}, platform: 'win32', userHome: 'C:\\u' })[0]?.folder, 'C:\\u\\.codex\\skills');
  });

  it("gives none for hosts whose plugin loads teamrig's skills", () => {
    assert.deepEqual(skillFolderPlacesOf({ host: bare, shippedHosts: { bare: shippedHost(bare) }, env: {}, platform: 'linux', userHome: '/srv/u' }), []);
  });
});

describe('identityOf', () => {
  const PROJECT = join('/', 'work', 'app');
  const TOLD = { CLAUDE_PROJECT_DIR: PROJECT, CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_KIND: 'bg' };
  const UNTOLD = { projectDir: undefined, startedAs: undefined, sessionKind: undefined, sessionId: undefined, forcedEffort: undefined };

  it('gives who the host says the run is, read from the environment of the run', () => {
    const world = quietWorld();
    assert.deepEqual(identityOf({ host: world.host, env: TOLD, platform: world.platform }), { ...UNTOLD, projectDir: PROJECT, startedAs: 'cli', sessionKind: 'bg' });
    assert.equal(identityOf({ host: world.host, env: { CLAUDE_CODE_EFFORT_LEVEL: 'low' }, platform: world.platform }).forcedEffort, 'low');
    assert.equal(identityOf({ host: world.host, env: { CLAUDE_CODE_SESSION_ID: 's-1' }, platform: world.platform }).sessionId, 's-1');
    assert.deepEqual(identityOf({ host: world.host, env: {}, platform: world.platform }), UNTOLD);
  });

  it('gives every part untold, and no refusal, on a host that tells nothing of its sessions, whatever the environment holds', () => {
    assert.deepEqual(identityOf({ host: bare, env: TOLD, platform: 'linux' }), UNTOLD);
    assert.deepEqual(identityOf({ host: HOOKS_ONLY_HOST, env: TOLD, platform: 'linux' }), UNTOLD);
  });

  it('asks the running host alone, with the environment and platform of the run', () => {
    const seen: Parameters<HostSource>[0][] = [];
    const telling: HostSource = (given) => {
      seen.push(given);
      const identity = { ...UNTOLD, projectDir: given.env['AGENT_ROOT'], startedAs: 'desk', sessionId: given.env['AGENT_SESSION'] };
      const childEnv = { session: [], parked: [], login: [] };
      const variables = { marks: ['AGENT_RUN'], identity: ['AGENT_SESSION', 'AGENT_ROOT'] };
      return { ...BARE, launcher: { programName: 'Agent', program: 'agent-desk', pluginManifest: undefined, launchArgs: () => [], variables, childEnv, identity: () => identity, isSessionProcess: () => false, isForkOf: () => false, backgroundJobSession: () => undefined, sessionPlaceOf: () => undefined, wake: unsupported('the agent wakes no session') } };
    };
    assert.deepEqual(identityOf({ host: telling, env: { AGENT_ROOT: PROJECT, CLAUDE_PROJECT_DIR: join('/', 'other') }, platform: 'darwin' }), {
      ...UNTOLD,
      projectDir: PROJECT,
      startedAs: 'desk',
    });
    assert.deepEqual(seen, [{ env: { AGENT_ROOT: PROJECT, CLAUDE_PROJECT_DIR: join('/', 'other') }, platform: 'darwin' }]);
  });
});

describe('launcherOf and launcherIfTold', () => {
  const START = { name: 'app-alpha', model: undefined, effort: 'high', resume: undefined, settingsFile: undefined, pluginDirs: [], prompt: 'Go on', sandbox: undefined, approval: undefined, network: undefined, pinsInConfig: false, writeFolders: [] };

  it("give the running host's own launcher: its program and the arguments it starts a session by", () => {
    const world = quietWorld();
    const shipped = launcherOf({ host: world.host, env: {}, platform: world.platform });
    assert.equal(shipped.program, 'claude');
    assert.deepEqual(shipped.launchArgs(START), ['--effort', 'high', '--name', 'app-alpha', '--', 'Go on']);
    const desk = hostStarting('agent-desk', (start) => ['start', `--as=${start.name ?? ''}`]);
    for (const launcher of [launcherOf({ host: desk, env: {}, platform: 'linux' }), launcherIfTold({ host: desk, env: {}, platform: 'linux' })]) {
      assert.equal(launcher?.program, 'agent-desk');
      assert.deepEqual(launcher?.launchArgs(START), ['start', '--as=app-alpha']);
    }
  });

  it('refuse with the reason of a host that tells nothing of its sessions, or give none where the caller goes on', () => {
    assert.throws(
      () => launcherOf({ host: bare, env: {}, platform: 'linux' }),
      (error) => {
        const { launcher } = BARE;
        return error instanceof RefusedError && isUnsupported(launcher) && error.message === launcher.notice;
      },
    );
    assert.equal(launcherIfTold({ host: bare, env: {}, platform: 'linux' }), undefined);
    assert.equal(launcherIfTold({ host: HOOKS_ONLY_HOST, env: {}, platform: 'linux' }), undefined);
  });
});

describe('sessionVariablesOf', () => {
  const SHIPPED = { marks: ['CLAUDECODE'], identity: ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_PROJECT_DIR'] };
  const OTHER = hostNaming({ marks: ['OTHER_AGENT', 'CLAUDECODE'], identity: ['OTHER_SESSION', 'CLAUDE_PROJECT_DIR'] });

  it("holds every shipped host's variables whatever host the run works in: never fewer than the shipped host's own", () => {
    const { shippedHosts, platform } = quietWorld();
    for (const [name, host] of RUNNING_HOSTS) {
      assert.deepEqual(sessionVariablesOf({ host, shippedHosts, env: {}, platform }), SHIPPED, name);
    }
    assert.deepEqual(sessionVariablesOf({ host: hostNaming({ marks: [], identity: [] }), shippedHosts, env: {}, platform }), SHIPPED);
  });

  it('adds the variables the running host names after the shipped ones, each name once', () => {
    const { shippedHosts, platform } = quietWorld();
    assert.deepEqual(sessionVariablesOf({ host: OTHER, shippedHosts, env: {}, platform }), {
      marks: ['CLAUDECODE', 'OTHER_AGENT'],
      identity: ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_PROJECT_DIR', 'OTHER_SESSION'],
    });
    assert.deepEqual(sessionVariablesOf({ host: OTHER, shippedHosts: {}, env: {}, platform }), { marks: ['OTHER_AGENT', 'CLAUDECODE'], identity: ['OTHER_SESSION', 'CLAUDE_PROJECT_DIR'] });
    assert.deepEqual(sessionVariablesOf({ host: bare, shippedHosts: { bare: shippedHost(bare) }, env: {}, platform }), { marks: [], identity: [] });
  });
});

describe('childEnvOf', () => {
  const SHIPPED_SESSION = [
    'CLAUDECODE',
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_PROJECT_DIR',
    'CLAUDE_CODE_CHILD_SESSION',
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_EXECPATH',
    'CLAUDE_CODE_MESSAGING_SOCKET',
    'CLAUDE_CODE_MESSAGING_TOKEN',
    'CLAUDE_CODE_SESSION_ATTENDED',
    'CLAUDE_PID',
  ];
  const SHIPPED_PARKED = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_PROJECT_DIR'];
  const SHIPPED_LOGIN = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];
  const OTHER = hostNaming({ marks: ['OTHER_AGENT'], identity: ['OTHER_SESSION', 'OTHER_ROOT'] }, {}, { session: ['OTHER_SOCKET', 'CLAUDE_PID'], parked: ['OTHER_SESSION', 'OTHER_TAB'], login: ['OTHER_KEY'] });

  it("leaves a child none of a shipped host's session variables and parks its marks, whatever host the run works in", () => {
    const { shippedHosts, platform } = quietWorld();
    for (const [name, host] of RUNNING_HOSTS) {
      const { session, parked } = childEnvOf({ host, shippedHosts, env: {}, platform });
      assert.deepEqual([session, parked], [SHIPPED_SESSION, SHIPPED_PARKED], name);
    }
  });

  it("keeps the running host's login alone: the shipped host's own, and none on a host that tells nothing of its sessions", () => {
    const { shippedHosts, platform } = quietWorld();
    assert.deepEqual(childEnvOf({ host: SHIPPED_HOST, shippedHosts, env: {}, platform }).login, SHIPPED_LOGIN);
    assert.deepEqual(childEnvOf({ host: OTHER, shippedHosts, env: {}, platform }).login, ['OTHER_KEY']);
    assert.deepEqual(childEnvOf({ host: bare, shippedHosts, env: {}, platform }).login, []);
    assert.deepEqual(childEnvOf({ host: HOOKS_ONLY_HOST, shippedHosts, env: {}, platform }).login, []);
  });

  it('adds what the running host names after the shipped names, each once: its marks and identity variables are session variables, and its marks are parked', () => {
    const { shippedHosts, platform } = quietWorld();
    assert.deepEqual(childEnvOf({ host: OTHER, shippedHosts, env: {}, platform }), {
      session: [...SHIPPED_SESSION, 'OTHER_SOCKET', 'OTHER_AGENT', 'OTHER_SESSION', 'OTHER_ROOT', 'OTHER_TAB'],
      parked: [...SHIPPED_PARKED, 'OTHER_SESSION', 'OTHER_TAB', 'OTHER_AGENT'],
      login: ['OTHER_KEY'],
      toolOutput: ['NO_COLOR'],
    });
    assert.deepEqual(childEnvOf({ host: bare, shippedHosts: { bare: shippedHost(bare) }, env: {}, platform }), { session: [], parked: [], login: [], toolOutput: [] });
  });

  it("parks the marks a shipped host declares while its session launcher is not built, and keeps its declared names from a child (T5188)", () => {
    const unbuilt = { name: 'Some CLI', ports: bare, sessionVariables: { marks: ['UNBUILT_AGENT'], identity: ['UNBUILT_SESSION'] }, repoGlobs: [] };
    const { session, parked } = childEnvOf({ host: bare, shippedHosts: { unbuilt }, env: {}, platform: 'linux' });
    assert.deepEqual([session, parked], [['UNBUILT_AGENT', 'UNBUILT_SESSION'], ['UNBUILT_AGENT']]);
  });

  it('ships no host whose login is not a credential variable, nor one that parks a credential', () => {
    const { shippedHosts, platform } = quietWorld();
    assert.ok(Object.keys(shippedHosts).length > 0);
    for (const { ports: host } of Object.values(shippedHosts)) {
      const { login, parked } = childEnvOf({ host, shippedHosts: {}, env: {}, platform });
      assert.ok(login.length > 0 && login.every((name) => CREDENTIAL_VARIABLES.includes(name)), login.join(' '));
      assert.ok(parked.every((name) => !CREDENTIAL_VARIABLES.includes(name)), parked.join(' '));
    }
  });

  // A parked step writes these names to disk, and the core keeps out only the credentials it knows by name (T4889 N1):
  // a host parking a socket or login token under a new name would write it out, so CI refuses the name first.
  it('ships no host that parks a name that reads as a secret', () => {
    const { shippedHosts, platform } = quietWorld();
    const secretLooking = /TOKEN|SECRET|KEY|PASSWORD|AUTH|CREDENTIAL/i;
    for (const [name, { ports: host }] of Object.entries(shippedHosts)) {
      const { parked } = childEnvOf({ host, shippedHosts: {}, env: {}, platform });
      assert.deepEqual(parked.filter((variable) => secretLooking.test(variable)), [], name);
    }
  });
});

describe('hookCallVariablesOf', () => {
  const SHIPPED_HOOK_CALL = [
    'CLAUDECODE',
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_PROJECT_DIR',
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE',
    'NO_COLOR',
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_TMPDIR',
  ];
  const OTHER = hostNaming(
    { marks: ['OTHER_AGENT'], identity: ['OTHER_SESSION', 'OTHER_ROOT'] },
    {},
    { session: ['OTHER_SOCKET'], parked: ['OTHER_SESSION', 'OTHER_TAB'], login: ['OTHER_KEY'], modes: ['OTHER_MODE'], toolOutput: ['OTHER_PLAIN'], folders: ['OTHER_HOME'] },
  );

  it("carries a shipped host's marks, identity, parked, mode, tool-output and folder variables, each once, whatever host the run works in", () => {
    const { shippedHosts, platform } = quietWorld();
    for (const [name, host] of RUNNING_HOSTS) {
      assert.deepEqual(hookCallVariablesOf({ host, shippedHosts, env: {}, platform }).slice(0, SHIPPED_HOOK_CALL.length), SHIPPED_HOOK_CALL, name);
    }
  });

  it('adds what the running host names after the shipped names', () => {
    const { shippedHosts, platform } = quietWorld();
    assert.deepEqual(hookCallVariablesOf({ host: OTHER, shippedHosts, env: {}, platform }), [
      ...SHIPPED_HOOK_CALL,
      'OTHER_AGENT',
      'OTHER_SESSION',
      'OTHER_ROOT',
      'OTHER_TAB',
      'OTHER_MODE',
      'OTHER_PLAIN',
      'OTHER_HOME',
    ]);
  });

  it("carries no host's login nor a session variable no teamrig code reads, such as a messaging socket or token", () => {
    const { shippedHosts, platform } = quietWorld();
    const carried = hookCallVariablesOf({ host: OTHER, shippedHosts, env: {}, platform });
    for (const left of ['OTHER_KEY', 'OTHER_SOCKET', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN']) {
      assert.ok(!carried.includes(left), left);
    }
    assert.ok(carried.every((name) => !CREDENTIAL_VARIABLES.includes(name)), carried.join(' '));
  });

  it('carries nothing on a host that tells nothing of its sessions, with no shipped host', () => {
    assert.deepEqual(hookCallVariablesOf({ host: bare, shippedHosts: {}, env: {}, platform: 'linux' }), []);
  });
});

describe('reliedVariablesOf', () => {
  /** What each shipped host sets for a session or teamrig reads of it; a new host adds its row. */
  const RELIED: Readonly<Record<string, readonly string[]>> = {
    'claude-code': [
      'CLAUDECODE',
      'CLAUDE_CODE_SESSION_ID',
      'CLAUDE_CODE_CHILD_SESSION',
      'CLAUDE_CODE_ENTRYPOINT',
      'CLAUDE_CODE_EXECPATH',
      'CLAUDE_CODE_MESSAGING_SOCKET',
      'CLAUDE_CODE_MESSAGING_TOKEN',
      'CLAUDE_CODE_SESSION_ATTENDED',
      'CLAUDE_PID',
      'CLAUDE_PROJECT_DIR',
      'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE',
      'NO_COLOR',
      'CLAUDE_CONFIG_DIR',
      'CLAUDE_CODE_TMPDIR',
      'CLAUDE_CODE_SESSION_KIND',
      'CLAUDE_CODE_EFFORT_LEVEL',
      'CLAUDE_CODE_DISABLE_TERMINAL_TITLE',
    ],
    'codex-cli': ['CODEX_THREAD_ID', 'CODEX_TOOL_CALL_ID', 'CODEX_HOME'],
    'antigravity-cli': [
      'ANTIGRAVITY_CONVERSATION_ID',
      'ANTIGRAVITY_AGENT',
      'ANTIGRAVITY_AGENTAPI_EXE',
      'ANTIGRAVITY_APP_DATA_DIR',
      'ANTIGRAVITY_CSRF_TOKEN',
      'ANTIGRAVITY_LS_ADDRESS',
      'ANTIGRAVITY_LS_VERSION',
      'ANTIGRAVITY_PROJECT_ID',
      'ANTIGRAVITY_SOURCE_METADATA',
      'ANTIGRAVITY_TRAJECTORY_ID',
    ],
    opencode: ['OPENCODE', 'OPENCODE_SESSION_ID', 'OPENCODE_TERMINAL', 'AGENT', 'AI_AGENT', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG'],
  };

  it('names what every shipped host sets or teamrig reads of it, each once, whatever host the run works in', async () => {
    const shippedHosts = await loadShippedHosts(hostDeps().run);
    assert.deepEqual(Object.keys(shippedHosts).sort(), Object.keys(RELIED).sort());
    const running = [...RUNNING_HOSTS, ...Object.entries(shippedHosts).map(([id, { ports }]) => [id, ports] as const)];
    for (const [name, host] of running) {
      const relied = reliedVariablesOf({ host, shippedHosts, env: {}, platform: 'linux' });
      for (const [id, names] of Object.entries(RELIED)) {
        assert.deepEqual(names.filter((variable) => !relied.includes(variable)), [], `${id}, running in ${name}`);
      }
      assert.equal(new Set(relied).size, relied.length);
    }
  });

  it('names every group a host declares but its login, and the names of one whose launcher is not built', () => {
    const grouped = hostNaming(
      { marks: ['OTHER_AGENT'], identity: ['OTHER_SESSION'] },
      {},
      { session: ['OTHER_SOCKET'], parked: ['OTHER_TAB'], login: ['OTHER_LOGIN'], modes: ['OTHER_MODE'], toolOutput: ['OTHER_PLAIN'], folders: ['OTHER_HOME'], reads: ['OTHER_KIND'] },
    );
    const relied = reliedVariablesOf({ host: grouped, shippedHosts: {}, env: {}, platform: 'linux' });
    assert.deepEqual(relied.filter((name) => name.startsWith('OTHER_')).sort(), ['OTHER_AGENT', 'OTHER_HOME', 'OTHER_KIND', 'OTHER_MODE', 'OTHER_PLAIN', 'OTHER_SESSION', 'OTHER_SOCKET', 'OTHER_TAB']);
    const unbuilt = { ...shippedHost(bare), sessionVariables: { marks: ['UNBUILT_AGENT'], identity: ['UNBUILT_SESSION'] } };
    assert.deepEqual(reliedVariablesOf({ host: bare, shippedHosts: { unbuilt }, env: {}, platform: 'linux' }), ['UNBUILT_AGENT', 'UNBUILT_SESSION']);
  });

  it('leaves a terminal host none of them to take, nor one its own process gets or a shipped terminal tells its panes by', async () => {
    const shippedHosts = await loadShippedHosts(hostDeps().run);
    const needed = await neededVariablesOf({ host: SHIPPED_HOST, shippedHosts, env: {}, platform: 'linux' });
    assert.notDeepEqual(needed.terminals, []);
    assert.deepEqual(takenSecretEnv([...needed.names, ...needed.terminals, ...SHORT_ENV_NAMES], needed).taken, []);
  });
});

describe('sessionProcessCheckOf', () => {
  const SHIPPED_PROGRAM = { name: 'claude.exe', commandLine: '' };
  const OTHER_PROGRAM = { name: 'agent-desk', commandLine: 'agent-desk --resume' };
  const SHELL = { name: 'bash', commandLine: 'bash -l' };

  it("knows a shipped host's session process whatever host the run works in, and no other program", () => {
    const { shippedHosts, platform } = quietWorld();
    for (const [name, host] of RUNNING_HOSTS) {
      const isSessionProcess = sessionProcessCheckOf({ host, shippedHosts, env: {}, platform });
      assert.deepEqual([SHIPPED_PROGRAM, OTHER_PROGRAM, SHELL].map(isSessionProcess), [true, false, false], name);
    }
  });

  it('adds the program the running host says runs its sessions, and takes none of the shipped ones away', () => {
    const { shippedHosts, platform } = quietWorld();
    const isSessionProcess = sessionProcessCheckOf({ host: hostRunning('agent-desk'), shippedHosts, env: {}, platform });
    assert.deepEqual([SHIPPED_PROGRAM, OTHER_PROGRAM, SHELL].map(isSessionProcess), [true, true, false]);
  });

  it('knows the running host alone when no host is shipped, and no process at all where no host tells of its sessions', () => {
    const alone = sessionProcessCheckOf({ host: hostRunning('agent-desk'), shippedHosts: {}, env: {}, platform: 'linux' });
    assert.deepEqual([SHIPPED_PROGRAM, OTHER_PROGRAM, SHELL].map(alone), [false, true, false]);
    const none = sessionProcessCheckOf({ host: bare, shippedHosts: { bare: shippedHost(bare) }, env: {}, platform: 'linux' });
    assert.deepEqual([SHIPPED_PROGRAM, OTHER_PROGRAM, SHELL].map(none), [false, false, false]);
  });
});

describe('sessionCommandLinesOf', () => {
  const SHIPPED_FORK = 'claude --resume c0 --fork-session';
  const OWN_FORK = 'agent-desk --branch-from c0';
  const PLAIN = 'claude --resume c0';
  const JOB = { name: 'node', commandLine: 'node job.js' };
  const SHIPPED_JOB = [JOB, { name: 'claude', commandLine: 'claude bg-pty-host --bg-pty-host sock 80 24 --session-id c0 -- node job.js' }];
  const OWN_JOB = [JOB, { name: 'agent-desk', commandLine: 'agent-desk job-host --as c1' }];
  const OWN_JOB_HOST = 'agent-desk job-host --as ';
  /** A host reading forks and jobs by flags of its own, as no shipped adapter spells them. */
  const OWN_LINES = hostReadingLines({
    isForkOf: (commandLine, session) => commandLine === `agent-desk --branch-from ${session}`,
    backgroundJobSession: ([, starter]) => (starter?.commandLine.startsWith(OWN_JOB_HOST) === true ? starter.commandLine.slice(OWN_JOB_HOST.length) : undefined),
  });

  it("reads a shipped host's fork and background job whatever host the run works in", () => {
    const { shippedHosts, platform } = quietWorld();
    for (const [name, host] of RUNNING_HOSTS) {
      const lines = sessionCommandLinesOf({ host, shippedHosts, env: {}, platform });
      assert.deepEqual([SHIPPED_FORK, OWN_FORK, PLAIN, undefined].map((line) => lines.isForkOf(line, 'c0')), [true, false, false, false], name);
      assert.deepEqual([lines.backgroundJobSession(SHIPPED_JOB), lines.backgroundJobSession(OWN_JOB)], ['c0', undefined], name);
    }
  });

  it("adds the running host's own reading, and takes none of the shipped ones away", () => {
    const { shippedHosts, platform } = quietWorld();
    const lines = sessionCommandLinesOf({ host: OWN_LINES, shippedHosts, env: {}, platform });
    assert.deepEqual([SHIPPED_FORK, OWN_FORK, PLAIN].map((line) => lines.isForkOf(line, 'c0')), [true, true, false]);
    assert.deepEqual([lines.backgroundJobSession(SHIPPED_JOB), lines.backgroundJobSession(OWN_JOB)], ['c0', 'c1']);
  });

  it('reads no fork or job where no host tells of its sessions', () => {
    const lines = sessionCommandLinesOf({ host: bare, shippedHosts: { bare: shippedHost(bare) }, env: {}, platform: 'linux' });
    assert.deepEqual([SHIPPED_FORK, OWN_FORK].map((line) => lines.isForkOf(line, 'c0')), [false, false]);
    assert.equal(lines.backgroundJobSession(SHIPPED_JOB), undefined);
  });
});

describe('hostHomeOf', () => {
  it("gives the host's own folder for the person of the run", () => {
    const world = quietWorld();
    assert.equal(hostHomeOf({ host: world.host, env: {}, platform: world.platform, userHome: USER_HOME }), join(USER_HOME, '.claude'));
    const moved = { CLAUDE_CONFIG_DIR: join('/', 'cfg') };
    assert.equal(hostHomeOf({ host: world.host, env: moved, platform: world.platform, userHome: USER_HOME }), join('/', 'cfg'));
  });

  it('refuses with the reason of a host whose folders are not known', () => {
    assert.throws(
      () => hostHomeOf({ host: bare, env: {}, platform: 'linux', userHome: USER_HOME }),
      (error) => error instanceof RefusedError && error.message === 'no folder of the host is known',
    );
  });
});

describe('sessionTranscriptsOf', () => {
  const PROJECT = join('/', 'work', 'app');

  it("finds the person's transcripts where the host keeps them, and refuses on a host that does not know where (T5582)", async () => {
    const world = quietWorld();
    const kept = join(USER_HOME, '.claude', 'projects', '-work-app', 'one.jsonl');
    const transcripts = new MemoryTranscripts();
    transcripts.set(kept, '{}');
    const found = sessionTranscriptsOf({ host: world.host, env: {}, platform: world.platform, userHome: USER_HOME, transcripts });
    assert.equal(await found.resumeFileOf(PROJECT, 'one'), kept);
    assert.throws(
      () => sessionTranscriptsOf({ host: UNKNOWN_PLACES_HOST, env: {}, platform: 'linux', userHome: USER_HOME, transcripts: new MemoryTranscripts() }),
      (error) => error instanceof RefusedError && error.message === NO_TRANSCRIPTS_FOLDER,
    );
  });

  it('refuses with the reason of a host whose transcript files teamrig does not find', () => {
    assert.throws(
      () => sessionTranscriptsOf({ host: bare, env: {}, platform: 'linux', userHome: USER_HOME, transcripts: new MemoryTranscripts() }),
      (error) => error instanceof RefusedError && error.message === 'no transcript file is found',
    );
  });

  it('lists through the run, so a session it wrote in the fixture world is found', async () => {
    const world = quietWorld();
    const transcripts = new MemoryTranscripts();
    const file = join(USER_HOME, '.claude', 'projects', '-work-app', 'one.jsonl');
    transcripts.set(file, '{}\n', 5);
    const found = sessionTranscriptsOf({ host: world.host, env: {}, platform: world.platform, userHome: USER_HOME, transcripts });
    assert.equal(await found.fileOf('one', PROJECT), file);
  });
});

describe('sessionTranscriptsIfKnown', () => {
  it("gives the person's transcripts, and nothing where the host does not know or find them", () => {
    const world = quietWorld();
    const run = { env: {}, userHome: USER_HOME, transcripts: new MemoryTranscripts() };
    assert.notEqual(sessionTranscriptsIfKnown({ ...run, host: world.host, platform: world.platform }), undefined);
    assert.equal(sessionTranscriptsIfKnown({ ...run, host: UNKNOWN_PLACES_HOST, platform: 'linux' }), undefined);
    assert.equal(sessionTranscriptsIfKnown({ ...run, host: bare, platform: 'linux' }), undefined);
  });
});

describe('hostHomeIfKnown', () => {
  it("gives the host's own folder for the person of the run, and nothing for a host whose folders are not known", () => {
    const world = quietWorld();
    assert.equal(hostHomeIfKnown({ host: world.host, env: {}, platform: world.platform, userHome: USER_HOME }), join(USER_HOME, '.claude'));
    assert.equal(hostHomeIfKnown({ host: bare, env: {}, platform: 'linux', userHome: USER_HOME }), undefined);
  });
});

describe('stepsOf', () => {
  it('gives the steps of the host the run is in', () => {
    const world = quietWorld();
    assert.equal(stepsOf({ host: world.host, env: {}, platform: world.platform }).exit, shippedSteps().exit);
  });

  it('refuses with the reason of a host that names no steps', () => {
    assert.throws(() => stepsOf({ host: bare, env: {}, platform: 'linux' }), (error) => error instanceof RefusedError && error.message === 'no steps are known');
  });
});

describe('hostNameOf', () => {
  it('gives the name of the host the run is in', () => {
    const world = quietWorld();
    assert.equal(hostNameOf({ ...world, env: {}, platform: 'linux' }), 'Claude Code');
  });

  it('gives the declared name of a shipped host whose launcher is not built, never another host’s (T6154)', () => {
    const shippedHosts = { ...quietWorld().shippedHosts, 'antigravity-cli': shippedHost(bare, [], 'Antigravity CLI') };
    assert.equal(hostNameOf({ host: bare, shippedHosts, env: {}, platform: 'linux' }), 'Antigravity CLI');
  });

  it('says the unnamed host’s word when no shipped adapter is the run’s host, never refusing', () => {
    assert.equal(hostNameOf({ host: bare, shippedHosts: {}, env: {}, platform: 'linux' }), UNNAMED_HOST);
  });
});

describe('hostNameIfKnown', () => {
  it('gives the declared name of the run’s host, its launcher built or not, or undefined when no shipped adapter is it', () => {
    const world = quietWorld();
    assert.equal(hostNameIfKnown({ ...world, env: {}, platform: 'linux' }), 'Claude Code');
    assert.equal(hostNameIfKnown({ host: bare, shippedHosts: { 'antigravity-cli': shippedHost(bare, [], 'Antigravity CLI') }, env: {}, platform: 'linux' }), 'Antigravity CLI');
    assert.equal(hostNameIfKnown({ host: bare, shippedHosts: {}, env: {}, platform: 'linux' }), undefined);
  });

  it('names a host no shipped adapter is by its own launcher, never by the default host it falls back to (T6154)', () => {
    const world = quietWorld();
    assert.equal(hostNameIfKnown({ ...world, host: hostCalled('Codex CLI', 'codex'), env: {}, platform: 'linux' }), 'Codex CLI');
  });
});

describe('recordHostNameOf', () => {
  it("names the host a session's record says it runs in, the default host when it says none, never the run's own", () => {
    const shippedHosts = { 'claude-code': shippedHost(SHIPPED_HOST, [], 'Claude Code'), 'codex-cli': shippedHost(SHIPPED_HOST, [], 'Codex CLI') };
    assert.equal(recordHostNameOf({ shippedHosts }, { host: 'codex-cli' }), 'Codex CLI');
    assert.equal(recordHostNameOf({ shippedHosts }, {}), 'Claude Code');
    assert.equal(recordHostNameOf({ shippedHosts }, { host: 'gone-cli' }), UNNAMED_HOST);
  });
});

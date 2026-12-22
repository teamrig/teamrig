import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Env } from '../../../plugin-api/index.ts';
import { stepTexts } from './step-texts.ts';
import { hostSteps, opencodeVersion, type StampReader } from './steps.ts';

const LINUX = hostSteps('linux');

const PATHS = {
  linux: '/srv/oc/plugins/teamrig/load-stamp.json',
  win32: 'C:\\agents\\oc\\plugins\\teamrig\\load-stamp.json',
} as const;

const ENVS = {
  linux: { OPENCODE_CONFIG_DIR: '/srv/oc' },
  win32: { OPENCODE_CONFIG_DIR: 'C:\\agents\\oc' },
} as const satisfies Readonly<Record<'linux' | 'win32', Env>>;

const stamp = (serverVersion: string): string => JSON.stringify({ v: 1, at: '2026-12-16T00:00:00.000Z', node: 'node', serverVersion });

/** A reader keyed by the exact expected stamp path, so each platform is tested without a real file. */
function readerFor(contents: Readonly<Record<string, string | undefined>>): StampReader {
  return (path) => contents[path];
}

const BOTH = (contents: string | undefined): StampReader => readerFor({ [PATHS.linux]: contents, [PATHS.win32]: contents });

describe('OpenCode steps', () => {
  it('names its session commands, a reload being an exit and resuming this session by id', () => {
    assert.equal(LINUX.reloadPlugins, "/exit, then opencode --session <this session's id, OPENCODE_SESSION_ID>");
    assert.equal(LINUX.exit, '/exit');
    assert.equal(LINUX.resume('ses_probe'), 'opencode --session ses_probe');
    assert.equal(LINUX.reloadPlugins.includes('--continue'), false);
  });

  it("never returns OpenCode's shell prefix for a plugin command, which OpenCode's tab has not yet", () => {
    const step = LINUX.pluginCommand('teamrig');
    assert.equal(step.includes('!'), false);
    assert.ok(step.includes('teamrig'));
    assert.match(step, /no in-tab plugin command/u);
  });

  it('names the opencode program commands that update the plugin and the host', () => {
    assert.equal(LINUX.updatePlugin('teamrig', 'teamrig'), 'opencode plugin update teamrig');
    assert.equal(LINUX.updateHost, 'opencode upgrade');
  });

  it('keeps only the reload that 2.5.1 has in its step text: no /reload-plugins, restart or opencode reload', () => {
    const text = stepTexts['host.hooks-file'] ?? '';
    assert.equal(text.includes('/reload-plugins'), false);
    assert.match(text, /Restart OpenCode/u);
    assert.match(text, /opencode reload/u);
  });

  it('names the config folder skills route and no longer says the skills step is unbuilt', () => {
    const text = stepTexts['host.skills-folder'] ?? '';
    assert.match(text, /skills\/teamrig/u);
    assert.match(text, /\.opencode\/skills/u);
    assert.match(text, /\.claude\/skills/u);
    assert.equal(text.includes('not built yet'), false);
  });

  it('declares OpenCode 2.5.1 as the oldest build', () => {
    assert.equal(LINUX.version?.minimum, '2.5.1');
  });

  it('reads an older version from the load stamp on Linux and Windows, by each exact path', () => {
    const reader = readerFor({ [PATHS.linux]: stamp('2.5.0'), [PATHS.win32]: stamp('2.5.0') });
    assert.equal(opencodeVersion(ENVS.linux, 'linux', reader), '2.5.0');
    assert.equal(opencodeVersion(ENVS.win32, 'win32', reader), '2.5.0');
  });

  it('reads the floor 2.5.1 as the running version on both platforms, with no real file', () => {
    const reader = readerFor({ [PATHS.linux]: stamp('2.5.1'), [PATHS.win32]: stamp('2.5.1') });
    assert.equal(opencodeVersion(ENVS.linux, 'linux', reader), '2.5.1');
    assert.equal(opencodeVersion(ENVS.win32, 'win32', reader), '2.5.1');
  });

  it('reads a newer version from the load stamp on Linux and Windows', () => {
    const reader = readerFor({ [PATHS.linux]: stamp('2.6.0'), [PATHS.win32]: stamp('2.5.2') });
    assert.equal(opencodeVersion(ENVS.linux, 'linux', reader), '2.6.0');
    assert.equal(opencodeVersion(ENVS.win32, 'win32', reader), '2.5.2');
  });

  it('reads a real temp load stamp through the default reader on this platform, and no version when it is missing', () => {
    const config = mkdtempSync(join(tmpdir(), 'teamrig-slice4-steps-'));
    try {
      const version = hostSteps(process.platform).version;
      if (version === undefined) assert.fail('hostSteps names no version');
      assert.equal(version.running({ OPENCODE_CONFIG_DIR: config }), undefined);
      const plugins = join(config, 'plugins', 'teamrig');
      mkdirSync(plugins, { recursive: true });
      writeFileSync(join(plugins, 'load-stamp.json'), stamp('2.5.1'));
      assert.equal(version.running({ OPENCODE_CONFIG_DIR: config }), '2.5.1');
    } finally {
      rmSync(config, { recursive: true, force: true });
    }
  });

  it('joins the default config folder with the platform path rules, through the injected reader', () => {
    const paths: string[] = [];
    const reader: StampReader = (path) => {
      paths.push(path);
      return undefined;
    };
    assert.equal(opencodeVersion({ XDG_CONFIG_HOME: '/srv/conf' }, 'linux', reader), undefined);
    assert.equal(opencodeVersion({ USERPROFILE: 'D:\\home\\ada' }, 'win32', reader), undefined);
    assert.deepEqual(paths, ['/srv/conf/opencode/plugins/teamrig/load-stamp.json', 'D:\\home\\ada\\.config\\opencode\\plugins\\teamrig\\load-stamp.json']);
  });

  it('tells no version when the stamp is missing, unreadable, blank or a newer format', () => {
    assert.equal(opencodeVersion(ENVS.linux, 'linux', BOTH(undefined)), undefined);
    assert.equal(opencodeVersion(ENVS.win32, 'win32', BOTH(undefined)), undefined);
    assert.equal(opencodeVersion(ENVS.linux, 'linux', BOTH('not json')), undefined);
    assert.equal(opencodeVersion(ENVS.win32, 'win32', BOTH('not json')), undefined);
    assert.equal(opencodeVersion(ENVS.linux, 'linux', BOTH(stamp(''))), undefined);
    assert.equal(opencodeVersion(ENVS.win32, 'win32', BOTH(stamp('   '))), undefined);
    const newerFormat = JSON.stringify({ v: 2, at: '2026-12-16T00:00:00.000Z', node: 'node', serverVersion: '2.5.1' });
    assert.equal(opencodeVersion(ENVS.linux, 'linux', BOTH(newerFormat)), undefined);
    assert.equal(opencodeVersion(ENVS.win32, 'win32', BOTH(newerFormat)), undefined);
    assert.equal(opencodeVersion({}, 'linux', BOTH(stamp('2.5.1'))), undefined);
  });
});

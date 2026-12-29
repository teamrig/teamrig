import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isRecord, recordField, stringField, type JsonRecord } from '../core/guards.ts';
import { KIT_INSTALL_ENTRIES, KIT_NAME } from '../core/home.ts';
import type { FileRoutes } from '../ports/host/index.ts';
import { hookEventOf, replyText } from '../testing/host.ts';
import { installGuardReply, type GuardedPlace, type InstallGuardEnv } from './install-guard.ts';

const KIT: GuardedPlace = {
  folder: 'C:/u/.teamrig',
  entries: KIT_INSTALL_ENTRIES,
  what: 'the teamrig install',
  writer: 'run `teamrig` from PATH',
};

const CODEX: GuardedPlace = {
  folder: 'C:/u/.codex',
  entries: ['hooks.json', 'config.toml'],
  suffixes: ['.config.toml'],
  what: "Codex CLI's hook files",
  writer: '`teamrig setup hooks`',
};

/** A path's spelling as the fake filesystem keys it: one slash, any case. */
function fileKey(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase();
}

/** The real path of each spelling the fake filesystem knows; a short name comes back unchanged, as Node gives it. */
const REAL: Readonly<Record<string, string>> = {
  [fileKey('C:/')]: 'C:/',
  [fileKey('C:/u')]: 'C:/u',
  [fileKey('C:/w')]: 'C:/w',
  [fileKey('C:/u/.teamrig')]: 'C:/u/.teamrig',
  [fileKey('C:/u/TEAMRI~1')]: 'C:/u/TEAMRI~1',
  [fileKey('C:/u/.teamrig/teams')]: 'C:/u/.teamrig/teams',
  [fileKey('C:/u/.codex')]: 'C:/u/.codex',
  [fileKey('C:/w/kit')]: 'C:/u/.teamrig',
};

interface GuardOptions {
  readonly platform?: NodeJS.Platform;
  readonly places?: readonly GuardedPlace[];
  readonly variables?: Readonly<Record<string, string | undefined>>;
  /** The host's own file tools; a host that reads files through its shell has none. */
  readonly fileRoutes?: FileRoutes | undefined;
}

/** A host with its own file read and search tools, as Claude Code's shape names them. */
const HOST_ROUTES: FileRoutes = { read: 'the Read tool', search: 'the Grep tool' };

function env(options: GuardOptions = {}): InstallGuardEnv {
  return {
    fileRoutes: 'fileRoutes' in options ? options.fileRoutes : HOST_ROUTES,
    cwd: 'C:/w',
    home: options.platform === 'linux' ? '/srv/u' : 'C:/u',
    platform: options.platform ?? 'win32',
    variables: options.variables ?? { USERPROFILE: 'C:\\u', TEAMRIG_HOME: 'C:/u/.teamrig', PATH: 'C:\\bin;C:\\u\\bin' },
    places: options.places ?? [KIT, CODEX],
    canonical: (path) => Promise.resolve(options.platform === 'linux' ? undefined : REAL[fileKey(path)]),
  };
}

function call(tool: string, input: JsonRecord, cwd = 'C:/w'): JsonRecord {
  return { tool_name: tool, tool_input: input, cwd };
}

/** The decision and reason the guard's reply gives as the shipped host writes it, or undefined for none. */
async function decide(payload: JsonRecord, guardEnv: InstallGuardEnv = env()): Promise<{ readonly decision: string; readonly reason: string } | undefined> {
  const output = replyText('tool-start', await installGuardReply(hookEventOf(payload, guardEnv.platform), guardEnv));
  if (output === '') {
    return undefined;
  }
  const parsed: unknown = JSON.parse(output);
  assert.ok(isRecord(parsed));
  const hook = recordField(parsed, 'hookSpecificOutput');
  assert.ok(hook !== undefined);
  return { decision: stringField(hook, 'permissionDecision') ?? '', reason: stringField(hook, 'permissionDecisionReason') ?? '' };
}

async function decisionOf(payload: JsonRecord, guardEnv?: InstallGuardEnv): Promise<string | undefined> {
  return (await decide(payload, guardEnv))?.decision;
}

describe('installGuardReply: Codex <name>.config.toml profiles (T5542)', () => {
  it('refuses a Write of a profile by any spelling: case, short name, trailing dots, stream, dot segments', async () => {
    const paths = [
      'C:/u/.codex/p.config.toml',
      'C:/U/.CODEX/P.CONFIG.TOML',
      'C:/u/.codex/PCONFI~1.TOM',
      'C:/u/.codex/p.config.toml. ',
      'C:/u/.codex/p.config.toml::$DATA',
      'C:/u/.codex/sessions/../p.config.toml',
      '../u/.codex/fast.config.toml',
    ];
    for (const path of paths) {
      assert.equal(await decisionOf(call('Write', { file_path: path, content: 'x' })), 'deny', path);
    }
  });

  it('refuses a profile named through a variable that holds the Codex home', async () => {
    const variables = { USERPROFILE: 'C:\\u', CODEX_HOME: 'C:/u/.codex', PATH: 'C:\\bin' };
    assert.equal(await decisionOf(call('Bash', { command: 'echo x > "$CODEX_HOME/p.config.toml"' }), env({ variables })), 'deny');
  });

  it('refuses a shell line that names a profile, runs where one is, or a glob or substitution that can end like one', async () => {
    const lines = ['cd ~/.codex && cat p.config.toml', 'rm ~/.codex/*', 'cp x ~/.codex/*.toml', 'cp x ~/.codex/*.t*', 'cp x ~/.codex/?.config.toml', 'cp x ~/.codex/[p].config.toml', 'cp x ~/.codex/p$(x)'];
    for (const command of lines) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
    assert.equal(await decisionOf(call('Bash', { command: 'echo x > p.config.toml' }, 'C:/u/.codex')), 'deny');
  });

  it('passes other names and folders in the Codex home, and a Read of a profile', async () => {
    for (const command of ['cat ~/.codex/*.jsonl', 'ls ~/.codex/sessions/*', 'cp x ~/.codex/p.config.toml.bak', 'cp x ~/.codex/sessions/x.config.toml']) {
      assert.equal(await decisionOf(call('Bash', { command })), undefined, command);
    }
    assert.equal(await decisionOf(call('Read', { file_path: 'C:/u/.codex/p.config.toml' })), undefined);
  });
});

describe('installGuardReply: the temporary copy of an entry', () => {
  const places: readonly GuardedPlace[] = [{ ...KIT, copies: true }];

  it('is refused as the entry is, by any spelling', async () => {
    for (const path of ['C:/u/.teamrig/current.json.77.1.tmp', 'C:/u/.teamrig/CURRENT.JSON.77.TMP', 'C:/u/TEAMRI~1/CURREN~1.TMP', 'C:/u/.teamrig/current.json.77.1.tmp. ', 'C:/u/.teamrig/current.json.77.1.tmp:s']) {
      assert.equal(await decisionOf(call('Write', { file_path: path, content: 'x' }), env({ places })), 'deny', path);
    }
    for (const command of [`rm ~/.${KIT_NAME}/current.json.77.1.tmp`, `rm ~/.${KIT_NAME}/*.tmp`, `rm ~/.${KIT_NAME}/current.json.7*`, `rm ~/.${KIT_NAME}/c*.?.t*`, `rm ~/.${KIT_NAME}/current.json.$(x)`, `cd ~/.${KIT_NAME} && rm current.json.77.tmp`]) {
      assert.equal(await decisionOf(call('Bash', { command }), env({ places })), 'deny', command);
    }
  });

  it('leaves other names open, and a place that keeps no copies', async () => {
    for (const command of [`rm ~/.${KIT_NAME}/notes.json.77.1.tmp`, `rm ~/.${KIT_NAME}/n*.tmp`, `rm ~/.${KIT_NAME}/current.json.7*.bak`, `rm ~/.${KIT_NAME}/current.json.old`]) {
      assert.equal(await decisionOf(call('Bash', { command }), env({ places })), undefined, command);
    }
    assert.equal(await decisionOf(call('Write', { file_path: 'C:/u/.codex/hooks.json.77.1.tmp', content: 'x' })), undefined);
  });
});

describe('installGuardReply: file tools', () => {
  it('refuses a Write or Edit of each guarded entry, and of what a guarded folder holds', async () => {
    for (const path of ['C:/u/.teamrig/current', 'C:/u/.teamrig/current.json', 'C:/u/.teamrig/installs.json', 'C:/u/.teamrig/bin/teamrig.cmd', 'C:/u/.codex/hooks.json', 'C:/u/.codex/config.toml']) {
      assert.equal(await decisionOf(call('Write', { file_path: path, content: 'x' })), 'deny', path);
    }
    assert.equal(await decisionOf(call('Edit', { file_path: 'C:\\U\\.TEAMRIG\\versions\\0.5.0\\dist\\main.js', old_string: 'a', new_string: 'b' })), 'deny');
  });

  it('refuses a Write or a shell line writing the install record, which kit uninstall writes the person\'s files from (T7191 F1 b)', async () => {
    assert.equal(await decisionOf(call('Write', { file_path: 'C:/u/.teamrig/install-record.json', content: '{}' })), 'deny');
    assert.equal(await decisionOf(call('Bash', { command: 'echo {} > C:/u/.teamrig/install-record.json' })), 'deny');
  });

  it('refuses a short name, trailing dots, a Git Bash drive and a path relative to the cwd', async () => {
    for (const path of ['C:/u/TEAMRI~1/CURREN~1.JSO', 'C:/u/.teamrig/current.json.', 'C:/u/.teamrig/versions./x', '/c/u/.teamrig/installs.json', '../u/.codex/HOOKS~1.JSO']) {
      assert.equal(await decisionOf(call('Write', { file_path: path, content: 'x' })), 'deny', path);
    }
  });

  it('refuses a path through a link to a guarded folder, by its real path', async () => {
    assert.equal(await decisionOf(call('Write', { file_path: 'C:/w/kit/bin/teamrig.cmd', content: 'x' })), 'deny');
  });

  it('refuses a device path, a share or a stream that names a guarded part', async () => {
    for (const path of ['\\\\?\\C:\\u\\.teamrig\\notes.md', 'C:/u/.teamrig/current.json:x', '\\\\host\\c$\\u\\.codex\\hooks.json']) {
      assert.equal(await decisionOf(call('Write', { file_path: path, content: 'x' })), 'deny', path);
    }
    assert.equal(await decisionOf(call('Write', { file_path: 'C:/w/notes.md:x', content: 'x' })), undefined);
  });

  it('holds a stream to the file it is on: a guarded file or the folder by any spelling is refused, another file passes (T5975)', async () => {
    for (const path of ['C:/u/.teamrig/current::$DATA', 'C:/u/TEAMRI~1/bin:s', 'C:/u/.teamrig:s', 'C:/u/.teamrig/current. :s', 'C:/u/.codex/HOOKS~1.JSO:s']) {
      assert.equal(await decisionOf(call('Write', { file_path: path, content: 'x' })), 'deny', path);
    }
    assert.equal(await decisionOf(call('Write', { file_path: 'C:/u/.teamrig/teams/shop/notes.md:x', content: 'x' })), undefined);
  });

  it('passes the kit home\'s other entries and other files', async () => {
    for (const path of ['C:/u/.teamrig/teams/shop/notes.md', 'C:/u/.teamrig/scratch/x', 'C:/u/.codex/sessions/a.jsonl', 'C:/w/current.json', 'C:/u/.teamrig-old/current']) {
      assert.equal(await decisionOf(call('Write', { file_path: path, content: 'x' })), undefined, path);
    }
  });

  it("names the place, what writes it, teamrig view and the host's own read tool in the reason (T7703)", async () => {
    const reply = await decide(call('Write', { file_path: 'C:/u/.codex/hooks.json', content: '{}' }));
    assert.ok(reply !== undefined);
    assert.ok(reply.reason.includes("Codex CLI's hook files (C:/u/.codex)"));
    assert.ok(reply.reason.includes('`teamrig setup hooks`'));
    assert.ok(reply.reason.includes('Read it with `teamrig view <path>` or the Read tool;'));
  });

  it('names only teamrig view on a host with no file read tool of its own, never another host\'s tool (T7703)', async () => {
    const reply = await decide(call('Write', { file_path: 'C:/u/.codex/hooks.json', content: '{}' }), env({ fileRoutes: undefined }));
    assert.ok(reply !== undefined);
    assert.ok(reply.reason.includes('Read it with `teamrig view <path>`;'));
    assert.ok(!reply.reason.includes('Read tool'));
  });

  it("says why a place that no guard runs from is kept, and names no way to read one that holds a secret", async () => {
    const places: readonly GuardedPlace[] = [{ ...KIT, why: 'what teamrig wakes a session by', secret: true }];
    const reply = await decide(call('Write', { file_path: 'C:/u/.teamrig/current', content: 'x' }), env({ places }));
    assert.ok(reply !== undefined);
    assert.ok(reply.reason.includes('is what teamrig wakes a session by, so no session writes it: run `teamrig` from PATH. It holds a secret, so no session reads it either;'), reply.reason);
    assert.ok(!reply.reason.includes('Read it with'), reply.reason);
  });

  it('leaves a Read open', async () => {
    assert.equal(await decisionOf(call('Read', { file_path: 'C:/u/.teamrig/current' })), undefined);
  });
});

describe('installGuardReply: a lone teamrig view line (T7703)', () => {
  it('passes a line that only runs teamrig view on a guarded entry, in either shell', async () => {
    assert.equal(await decisionOf(call('Bash', { command: 'teamrig view C:/u/.teamrig/current.json' })), undefined);
    assert.equal(await decisionOf(call('PowerShell', { command: 'teamrig view C:\\u\\.codex\\hooks.json --lines 1-40' })), undefined);
  });

  it('refuses one that writes, adds a command, names its program by a path or holds a variable', async () => {
    for (const command of ['teamrig view C:/u/.teamrig/current.json > C:/u/.teamrig/current', 'teamrig view C:/u/.teamrig/current | tee C:/u/.teamrig/current', 'teamrig view C:/u/.teamrig/current; rm -rf C:/u/.teamrig/bin', 'C:/w/teamrig view C:/u/.teamrig/current', 'teamrig view "$TEAMRIG_HOME/current"']) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
  });
});

describe('installGuardReply: shell lines', () => {
  it('refuses a line naming a guarded entry by any spelling of its folder', async () => {
    const lines = [
      'rm -r ~/.teamrig/versions',
      'cat C:/u/TEAMRI~1/CURREN~1.JSO',
      'echo x > /c/u/.teamrig/current',
      'wsl rm -rf /mnt/c/u/.t*',
      'wsl -d Ubuntu rm -rf /mnt/c/u/.teamrig',
      'cp a "$TEAMRIG_HOME/installs.json"',
      'cp a ${TEAMRIG_HOME}/bin/teamrig',
      'echo {} > "$USERPROFILE/.codex/hooks.json"',
      'rm -rf .teamrig/bin',
    ];
    for (const command of lines) {
      assert.equal(await decisionOf(call('Bash', { command }, 'C:/u')), 'deny', command);
    }
    assert.equal(await decisionOf(call('PowerShell', { command: 'Remove-Item $env:USERPROFILE\\.teamrig\\current' })), 'deny');
    assert.equal(await decisionOf(call('PowerShell', { command: 'Set-Content %USERPROFILE%\\.codex\\config.toml x' })), 'deny');
  });

  it('passes a prose word holding a colon and a path in the kit home\'s open part (T5975)', async () => {
    const bash = [
      'teamrig add --description "Write-up: C:/u/.teamrig/teams/t/tasks/T1/fix.md. lands: the PASS"',
      'teamrig set T1 --evidence "C:/u/.teamrig/teams/t/x.md (verdict: parity)"',
      'teamrig audit --file C:/u/.teamrig/teams/t/tasks/T1/step.ps1',
      `node -e "console.log('a' + ':' + 'C:/u/.teamrig/teams/t')"`,
    ];
    for (const command of bash) {
      assert.equal(await decisionOf(call('Bash', { command })), undefined, command);
    }
    const powershell = "teamrig inbox add --to x --text 'T1 done: C:\\u\\.teamrig\\teams\\t\\n.md. Beta: 1.02'";
    assert.equal(await decisionOf(call('PowerShell', { command: powershell })), undefined);
  });

  it('still refuses a shell line writing a stream of a guarded entry (T5975)', async () => {
    for (const command of ['echo x > C:/u/.teamrig/current:s', 'echo x > "C:/u/.teamrig/current.json::$DATA"', 'cp a C:/u/TEAMRI~1/installs.json:s']) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
  });

  it("passes a guarded entry named only in a teamrig record command's prose (T6785)", async () => {
    const bash = [
      "teamrig set T1 --status verifying --note 'rm -rf ~/.teamrig/versions then reinstall'",
      'teamrig inbox add --to x --text "C:/u/.teamrig/current.json moved" && teamrig update T1 --proof \'~/.codex/hooks.json\'',
      "teamrig approve T1 --note 'cd ~/.teamrig && rm current'",
    ];
    for (const command of bash) {
      assert.equal(await decisionOf(call('Bash', { command }, 'C:/u')), undefined, command);
    }
    assert.equal(await decisionOf(call('PowerShell', { command: "teamrig set T1 --note '$env:USERPROFILE\\.teamrig\\current'" })), undefined);
  });

  it('still refuses a record command whose own words, a substitution or another program reach a guarded entry (T6785)', async () => {
    const bash = [
      "teamrig set T1 --note 'x' > ~/.teamrig/current",
      "teamrig set T1 --note 'x' > C:/u/.teamrig/current",
      'teamrig set T1 --note "$(rm -rf C:/u/.teamrig/versions)"',
      "teamrig set T1 --note 'x' && rm -rf C:/u/.teamrig/versions",
      "teamrig key add --note 'C:/u/.teamrig/current'",
      "teamrig set C:/u/.teamrig/current --note 'x'",
    ];
    for (const command of bash) {
      assert.equal(await decisionOf(call('Bash', { command }, 'C:/u')), 'deny', command);
    }
  });

  it('refuses a guarded entry as a word of its own once the line names the folder, or runs in it', async () => {
    assert.equal(await decisionOf(call('Bash', { command: 'cd ~/.teamrig && rm current' })), 'deny');
    assert.equal(await decisionOf(call('Bash', { command: 'rm ./current.json' }, 'C:/u/.teamrig')), 'deny');
    assert.equal(await decisionOf(call('Bash', { command: 'echo x > installs.json' }, 'C:/u/.teamrig')), 'deny');
  });

  it('each shell spelling resolves to the guarded path: dot segments, quotes inside a name, escapes and variables', async () => {
    const bash = ['echo 0.0.1 > ~/.teamrig/teams/../current', `echo 0.0.1 > ~/.teamrig/cu''rrent`, 'echo 0.0.1 > ~/.teamrig/"current"', 'cat C:/u/.codex/./hooks.json'];
    for (const command of bash) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
    const powershell = [
      "Set-Content ~\\.teamrig\\`current '0.0.1'",
      "Set-Content ${env:USERPROFILE}\\.teamrig\\current '0.0.1'",
      "Set-Content $HOME\\.teamrig\\current '0.0.1'",
      "Set-Content '~\\.teamrig\\teams\\..\\current' '0.0.1'",
    ];
    for (const command of powershell) {
      assert.equal(await decisionOf(call('PowerShell', { command })), 'deny', command);
    }
  });

  it('each shell spelling resolves to the guarded path from a cwd inside the kit home', async () => {
    assert.equal(await decisionOf(call('Bash', { command: 'echo 0.0.1 > ../../current' }, 'C:/u/.teamrig/teams/t')), 'deny');
    assert.equal(await decisionOf(call('PowerShell', { command: "Set-Content ..\\..\\installs.json '{}'" }, 'C:/u/.teamrig/teams/t')), 'deny');
  });

  it('refuses a glob or a substitution that can complete to a guarded entry', async () => {
    for (const command of ['cp evil.toml ~/.codex/conf*.toml', 'rm ~/.teamrig/*', 'rm ~/.tea*/current', 'cp a ~/.teamrig/$(echo current)', 'cp a ~/.codex/hooks.[j]son']) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
    assert.equal(await decisionOf(call('PowerShell', { command: "Set-Content ~\\.teamrig\\curr* '0.0.1'" })), 'deny');
  });

  it('refuses the guarded folder itself, or a glob that can match its name, for any command (T5364 R1)', async () => {
    const bash = ['rm -rf ~/.teamrig', 'mv ~/.teamrig ~/old', 'rm -rf ~/.codex', 'rm -rf ~/.teamrig/', 'rm -rf ~/.t*', 'ls ~/*', 'rm -rf C:/u/TEAMRI~1'];
    for (const command of bash) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
    for (const command of ['Remove-Item -Recurse ~\\.teamrig', 'Remove-Item -Recurse ~\\*', 'Move-Item $env:USERPROFILE\\.codex C:\\old']) {
      assert.equal(await decisionOf(call('PowerShell', { command })), 'deny', command);
    }
    assert.equal(await decisionOf(call('Write', { file_path: 'C:/u/.teamrig', content: 'x' })), 'deny');
  });

  it('passes an ancestor of a guarded folder, and a glob at home that cannot match its name', async () => {
    for (const command of ['ls ~', 'ls ~/*.md', 'rm -rf ~/old', 'echo hi > ~/$(x)']) {
      assert.equal(await decisionOf(call('Bash', { command })), undefined, command);
    }
    assert.equal(await decisionOf(call('PowerShell', { command: 'Get-ChildItem ~\\*.log' })), undefined);
  });

  it('passes a glob, a substitution or a dot segment that stays outside the guarded entries', async () => {
    const lines = ['ls ~/.teamrig/teams/*', 'ls ~/.teamrig/t*', 'echo ~/$(date)', 'cat ~/.codex/sessions/*.jsonl', 'git status'];
    for (const command of lines) {
      assert.equal(await decisionOf(call('Bash', { command })), undefined, command);
    }
    assert.equal(await decisionOf(call('Bash', { command: 'echo hi > ../t2/notes.md' }, 'C:/u/.teamrig/teams/t')), undefined);
    assert.equal(await decisionOf(call('PowerShell', { command: "Set-Content ..\\t2\\notes.md 'hi'" }, 'C:/u/.teamrig/teams/t')), undefined);
  });

  it('names no path past the place in the reason of a word it resolves', async () => {
    const reply = await decide(call('Bash', { command: 'echo 0.0.1 > ~/.teamrig/teams/../current' }));
    assert.ok(reply !== undefined);
    assert.ok(reply.reason.includes('(C:/u/.teamrig)'));
    assert.ok(!reply.reason.includes('current'), reply.reason);
  });

  it('resolves the words after a cd, pushd or Set-Location in the line against that folder (T5364 R2)', async () => {
    const bash = [
      'cd ~/.teamrig/teams && echo 0.0.1 > ../current',
      'pushd ~/.teamrig/teams && echo 0.0.1 > ../current',
      'cd /c/u/.codex; cp evil.toml config.toml',
      'cd ~/.team* && echo 0.0.1 > current',
      'cd ~/$(x) && echo 0.0.1 > current',
    ];
    for (const command of bash) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
    const powershell = ["Set-Location ~\\.teamrig\\teams; Set-Content ..\\current '0.0.1'", "sl -Path $HOME\\.codex\\sessions; Set-Content ..\\hooks.json '{}'"];
    for (const command of powershell) {
      assert.equal(await decisionOf(call('PowerShell', { command })), 'deny', command);
    }
  });

  it('passes the words after a cd that stays outside the guarded entries, in a subshell, or to an unknown folder', async () => {
    const lines = [
      'cd ~/.teamrig/teams/t && echo hi > notes.md',
      '(cd ~/.teamrig/teams/t) && echo hi > ../../cur?ent',
      'cd $(git rev-parse --show-toplevel) && echo hi > current',
      'cd ~/$(x) && npm test',
      'cd ~/.teamrig/teams && cd t && echo hi > ../t2/notes.md',
    ];
    for (const command of lines) {
      assert.equal(await decisionOf(call('Bash', { command })), undefined, command);
    }
  });

  it('resolves a bash variable the line binds before it reads it (T5364 R3)', async () => {
    const lines = ['X=~/.teamrig; echo 0.0.1 > $X/current', 'K=C:/u/.codex && cp evil.toml "$K/config.toml"', 'export D=~/.teamrig/teams; echo 0.0.1 > ${D}/../current', 'X=~/.teamrig; rm -rf $X'];
    for (const command of lines) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
  });

  it('reads a bash variable bound to a pattern as that pattern, which its unquoted use completes (T5369)', async () => {
    for (const command of ['X=~/.t*; rm -rf $X', 'X=~/.t*; bash -c "rm -rf $X"', 'X=/c/u/.co?ex; rm -rf $X/hooks.json', 'X=~/.teamrig/cur[r]ent; echo 0.0.1 > $X']) {
      assert.equal(await decisionOf(call('Bash', { command }, 'C:/u')), 'deny', command);
    }
  });

  it('reads every value a bash line gives a variable: declaration builtins, groups, functions, if bodies (T5378)', async () => {
    const lines = [
      'declare X=~/.teamrig; rm -rf $X/current',
      'declare X=~/.t*; rm -rf $X',
      'declare -x X=~/.t*; rm -rf $X',
      'typeset X=~/.t*; rm -rf $X',
      'local X=~/.t*; rm -rf $X',
      'readonly X=~/.t*; rm -rf $X',
      'readonly X=~/.teamrig; rm -rf $X/current',
      'export X=~/.teamrig; rm -rf $X/current',
      'f() { X=~/.t*; rm -rf $X; }; f',
      'function f { X=~/.t*; rm -rf $X; }; f',
      '{ X=~/.t*; rm -rf $X; }',
      'X=~/.teamrig; f() { rm -rf $X; }; f',
      'if true; then X=~/.t*; fi; rm -rf $X',
      'X=/tmp; X=~/.teamrig; rm -rf $X',
      'X=~/.teamrig; X=/tmp; rm -rf $X',
    ];
    for (const command of lines) {
      assert.equal(await decisionOf(call('Bash', { command }, 'C:/u')), 'deny', command);
    }
  });

  it('refuses a bash line reading a variable a declaration option may change, or bound in too many ways (T5378)', async () => {
    const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name) => `${name}=/a; ${name}=/b`).join('; ');
    const lines = ['X=~/.TEAMRIG; declare -l X; rm -rf $X', 'declare -n X=Y; Y=~/.teamrig; rm -rf $X', 'declare $o X=~/.teamrig; rm -rf $X', `${many}; echo hi > $A$B$C$D$E$F$G`];
    for (const command of lines) {
      const decided = await decide(call('Bash', { command }, 'C:/u'));
      assert.equal(decided?.decision, 'deny', command);
      assert.match(decided.reason, /binds its variables in more than 64 ways, or reads one/, command);
    }
  });

  it('passes a bash line whose declaration options keep values, or that never reads the name they change (T5378)', async () => {
    for (const command of ['declare -p X; echo hi > notes.md', 'declare -l Y=A; X=/tmp; rm -rf $X', 'declare -rx X=/tmp; rm -rf $X/a']) {
      assert.equal(await decisionOf(call('Bash', { command }, 'C:/u')), undefined, command);
    }
  });

  it('passes a bash variable the line binds outside the guarded entries, or to a value only known when it runs', async () => {
    for (const command of ['X=~/.teamrig/teams/t; echo hi > $X/notes.md', 'X=$(mktemp -d); echo hi > $X/current', 'X=~/.teamrig/t*; ls $X', 'X=~/*.md; rm $X']) {
      assert.equal(await decisionOf(call('Bash', { command })), undefined, command);
    }
  });

  it('reads the line a nested shell runs with the same word pass (T5365 R4)', async () => {
    const bash = [
      'bash -c "rm -rf ~/.teamrig"',
      'sh -c "rm -rf ~/.teamrig"',
      'powershell -Command "Remove-Item -Recurse ~\\.teamrig"',
      "bash -c 'cd ~/.teamrig/teams && echo 0.0.1 > ../current'",
      'bash -c \'echo 0.0.1 > ~/.teamrig/cu""rrent\'',
      "bash -c \"sh -c 'rm -rf ~/.codex'\"",
      "eval 'cd ~/.teamrig' && rm -rf current",
      'bash <<EOF\nrm -rf ~/.teamrig\nEOF',
    ];
    for (const command of bash) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
    const powershell = ['pwsh -Command "Remove-Item -Recurse ~\\.teamrig"', "bash -c 'rm -rf ~/.teamrig'"];
    for (const command of powershell) {
      assert.equal(await decisionOf(call('PowerShell', { command })), 'deny', command);
    }
  });

  it('passes a nested shell line that stays outside the guarded entries, and a nested cd that does not carry out', async () => {
    const lines = [
      "bash -c 'cd ~/.teamrig/teams/t && echo hi > notes.md'",
      'bash -c "echo hi > ~/.teamrig/teams/t/n.md"',
      "bash -c 'cd ~/.teamrig/teams' && echo hi > ../current",
      "sh -c 'rm -rf node_modules'",
    ];
    for (const command of lines) {
      assert.equal(await decisionOf(call('Bash', { command })), undefined, command);
    }
  });

  it('reads the static text a line pipes or substitutes into a shell that runs its stdin (T5366 R5)', async () => {
    const bash = [
      "echo 'rm -rf ~/.t*' | bash",
      "printf 'rm -rf ~/.t*\\n' | bash",
      "echo 'rm -rf ~/.t*' | sh -s",
      "cat <<'EOF' | bash\nrm -rf ~/.t*\nEOF",
      "bash -s < <(echo 'rm -rf ~/.t*')",
      "source <(echo 'rm -rf ~/.t*')",
      ". <(printf 'rm -rf ~/.t*')",
      'X=~/.teamrig; echo "rm -rf $X/current" | bash',
    ];
    for (const command of bash) {
      assert.equal(await decisionOf(call('Bash', { command })), 'deny', command);
    }
    const powershell = ["'Remove-Item -Recurse ~\\*' | iex", "Write-Output 'Remove-Item -Recurse ~\\.t*' | powershell -Command -"];
    for (const command of powershell) {
      assert.equal(await decisionOf(call('PowerShell', { command })), 'deny', command);
    }
  });

  it('passes a piped feed outside the guarded entries, one the line cannot show, and static text piped to a non-shell', async () => {
    const bash = [
      "echo 'npm test' | bash",
      "echo 'rm -rf ~/.t*' > notes.md",
      "echo 'rm -rf ~/.t*' | grep rm",
      'cat x.sh | bash',
      "source <(echo 'export A=1')",
    ];
    for (const command of bash) {
      assert.equal(await decisionOf(call('Bash', { command })), undefined, command);
    }
    assert.equal(await decisionOf(call('PowerShell', { command: "'Get-ChildItem C:\\w\\src' | iex" })), undefined);
  });

  it('reads shells nested 8 deep, and refuses a line nesting them deeper (T5366 R6)', async () => {
    const nested = (depth: number, inner: string): string => `${'eval '.repeat(depth)}${inner}`;
    assert.equal(await decisionOf(call('Bash', { command: nested(8, "'rm -rf ~/.t*'") })), 'deny');
    assert.equal(await decisionOf(call('Bash', { command: nested(8, 'echo hi') })), undefined);
    const deep = await decide(call('Bash', { command: nested(9, 'echo hi') }));
    assert.equal(deep?.decision, 'deny');
    assert.match(deep?.reason ?? '', /more than 8 deep/);
  });

  it("reads cmd's caret escape in a line the caller hands cmd unquoted (T5366 R7)", async () => {
    const powershell = [
      'cmd /c rmdir /s /q %USERPROFILE%\\.team^rig',
      'cmd /c rmdir /s /q %USERPROFILE%\\.teamri^g',
      "Start-Process cmd -ArgumentList '/c rmdir /s /q %USERPROFILE%\\.team^rig'",
      "Start-Process cmd -ArgumentList '/c','rmdir','/s','/q','%USERPROFILE%\\.team^rig'",
      "Start-Process cmd '/c rmdir /s /q %USERPROFILE%\\.team^rig'",
    ];
    for (const command of powershell) {
      assert.equal(await decisionOf(call('PowerShell', { command })), 'deny', command);
    }
    assert.equal(await decisionOf(call('Bash', { command: 'cmd //c rmdir //s //q %USERPROFILE%\\\\.team^rig' })), 'deny');
    assert.equal(await decisionOf(call('PowerShell', { command: 'cmd /c rmdir /s /q %USERPROFILE%\\.team^rig-old' })), undefined);
  });

  it('refuses any line run inside a guarded entry', async () => {
    assert.equal(await decisionOf(call('Bash', { command: 'ls' }, 'C:/u/.teamrig/versions/0.5.0')), 'deny');
  });

  it('passes the kit home\'s other entries, lookalike folders and a variable holding a path list', async () => {
    const lines = ['ls ~/.teamrig/teams/shop', 'cat ~/.teamrig-old/current', 'cat ~/.teamrig.bak/current', 'rm current.json', 'echo $PATH/current'];
    for (const command of lines) {
      assert.equal(await decisionOf(call('Bash', { command })), undefined, command);
    }
    assert.equal(await decisionOf(call('Bash', { command: 'rm current' }, 'C:/u/.teamrig/teams')), undefined);
  });
});

describe('installGuardReply: a whole folder (the plugin folders a launch loads)', () => {
  const PLUGIN: GuardedPlace = { folder: 'C:/p/kit-plugin', entries: [], whole: true, what: 'a plugin folder every session loads', writer: 'the owner updates it' };
  const pluginEnv = env({ places: [PLUGIN] });

  it('refuses a file tool writing anything at or below the folder, by any spelling', async () => {
    const paths = ['C:/p/kit-plugin/.claude-plugin/plugin.json', 'C:\\P\\KIT-PLUGIN\\hooks\\hooks.json', 'C:/p/kit-plugin', '/c/p/kit-plugin/a.md', 'C:/p/kit-plugin./a.md', '../p/kit-plugin/new/file.ts'];
    for (const path of paths) {
      assert.equal(await decisionOf(call('Write', { file_path: path, content: 'x' }), pluginEnv), 'deny', path);
    }
    assert.equal(await decisionOf(call('Edit', { file_path: 'kit-plugin/dist/main.js', old_string: 'a', new_string: 'b' }, 'C:/p'), pluginEnv), 'deny');
    assert.equal(await decisionOf(call('NotebookEdit', { notebook_path: 'C:/p/kit-plugin/n.ipynb', new_source: 'x' }), pluginEnv), 'deny');
  });

  it('refuses a shell line naming the folder or anything in it, or run inside it', async () => {
    for (const command of ['rm -rf C:/p/kit-plugin', 'echo x > C:/p/kit-plugin/hooks/hooks.json', 'cat C:\\p\\kit-plugin\\a.md', 'cd C:/p && rm -r kit-plugin', 'rm C:/p/kit-*/x', 'mv C:/p/kit-plugin C:/p/old']) {
      assert.equal(await decisionOf(call('Bash', { command }), pluginEnv), 'deny', command);
    }
    assert.equal(await decisionOf(call('Bash', { command: 'ls' }, 'C:/p/kit-plugin/hooks'), pluginEnv), 'deny');
  });

  it('passes a sibling with the folder as a prefix, the folder above it and the Read tool', async () => {
    for (const path of ['C:/p/kit-plugin-old/a.md', 'C:/p/kit-plugins/a.md', 'C:/p/a.md']) {
      assert.equal(await decisionOf(call('Write', { file_path: path, content: 'x' }), pluginEnv), undefined, path);
    }
    for (const command of ['ls C:/p', 'cat C:/p/kit-plugin-old/a.md', 'git status']) {
      assert.equal(await decisionOf(call('Bash', { command }), pluginEnv), undefined, command);
    }
    assert.equal(await decisionOf(call('Read', { file_path: 'C:/p/kit-plugin/a.md' }), pluginEnv), undefined);
  });

  it('names the folder and its writer in the reason', async () => {
    const reply = await decide(call('Write', { file_path: 'C:/p/kit-plugin/a.md', content: 'x' }), pluginEnv);
    assert.ok(reply !== undefined);
    assert.ok(reply.reason.includes('a plugin folder every session loads (C:/p/kit-plugin)'), reply.reason);
    assert.ok(reply.reason.includes('the owner updates it'), reply.reason);
  });

  it('on posix, refuses the folder under home by its path, ~ or $HOME', async () => {
    const posixEnv = env({ platform: 'linux', places: [{ ...PLUGIN, folder: '/srv/u/dev/kit-plugin' }], variables: { HOME: '/srv/u' } });
    assert.equal(await decisionOf(call('Write', { file_path: '/srv/u/dev/kit-plugin/hooks/hooks.json', content: 'x' }, '/srv/w'), posixEnv), 'deny');
    for (const command of ['rm ~/dev/kit-plugin/a.md', 'echo x > $HOME/dev/kit-plugin/a.md', 'rm -rf /srv/u/dev/kit-plugin']) {
      assert.equal(await decisionOf(call('Bash', { command }, '/srv/w'), posixEnv), 'deny', command);
    }
    for (const command of ['ls ~/dev', 'rm ~/dev/kit-plugin2/a.md', 'rm -rf ~/dev/old']) {
      assert.equal(await decisionOf(call('Bash', { command }, '/srv/w'), posixEnv), undefined, command);
    }
  });
});

describe('installGuardReply: posix', () => {
  const posixKit: GuardedPlace = { ...KIT, folder: '/srv/u/.teamrig' };
  const posixEnv = env({ platform: 'linux', places: [posixKit], variables: { HOME: '/srv/u', PATH: '/usr/bin:/bin' } });

  it('refuses a write and a shell line naming the kit, by its path, ~ or $HOME', async () => {
    assert.equal(await decisionOf(call('Write', { file_path: '/srv/u/.teamrig/current', content: 'x' }, '/srv/w'), posixEnv), 'deny');
    for (const command of ['rm ~/.teamrig/current', 'rm $HOME/.teamrig/bin/teamrig', 'rm /srv/u/.teamrig/versions -r']) {
      assert.equal(await decisionOf(call('Bash', { command }, '/srv/w'), posixEnv), 'deny', command);
    }
  });

  it('passes the kit\'s teams folder', async () => {
    assert.equal(await decisionOf(call('Write', { file_path: '/srv/u/.teamrig/teams/shop/a.md', content: 'x' }, '/srv/w'), posixEnv), undefined);
    assert.equal(await decisionOf(call('Bash', { command: 'ls ~/.teamrig/teams' }, '/srv/w'), posixEnv), undefined);
  });
});

describe('installGuardReply: reached paths and words for refusal triage (#3649)', () => {
  const reachedOf = async (event: ReturnType<typeof call>, guardEnv: InstallGuardEnv = env()): Promise<readonly string[] | undefined> => {
    const reply = await installGuardReply(hookEventOf(event), guardEnv);
    return reply?.verdict?.kind === 'deny' ? reply.verdict.reached : undefined;
  };

  it('names the path reached by a file edit or an unheld alias', async () => {
    assert.deepEqual(await reachedOf(call('Write', { file_path: 'C:/u/.teamrig/current', content: 'x' })), ['C:/u/.teamrig/current']);
    assert.deepEqual(await reachedOf(call('Write', { file_path: 'C:/u/TEAMRI~1/current', content: 'x' })), ['C:/u/TEAMRI~1/current']);
  });

  it('names the cwd, matched entry path, or folder and entry word from a shell line', async () => {
    assert.deepEqual(await reachedOf(call('Bash', { command: 'ls' }, 'C:/u/.teamrig/current')), ['C:/u/.teamrig/current']);
    assert.deepEqual(await reachedOf(call('Bash', { command: 'echo ok && rm ~/.teamrig/current' })), ['~/.teamrig/current']);
    assert.deepEqual(await reachedOf(call('Bash', { command: 'ls ~/.teamrig && rm current' })), ['~/.teamrig', 'current']);
    assert.deepEqual(await reachedOf(call('Bash', { command: 'rm current' }, 'C:/u/.teamrig')), ['C:/u/.teamrig', 'current']);
  });

  it('names the shell word reached through quotes, globbing, cd or record-command arguments without PUA marks', async () => {
    assert.deepEqual(await reachedOf(call('Bash', { command: 'rm ~/.t*/current' })), ['~/.t*/current']);
    assert.deepEqual(await reachedOf(call('Bash', { command: 'X=~/.teamrig; rm "$X/current"' })), ['C:/u/.teamrig/current']);
    assert.deepEqual(await reachedOf(call('Bash', { command: 'rm "C:/w/kit/current"' })), ['C:/w/kit/current']);
    assert.deepEqual(await reachedOf(call('Bash', { command: 'teamrig add --title "ok" --note "ok" --file C:/w/kit/current' })), ['C:/w/kit/current']);
  });
});

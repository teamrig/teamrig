import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_GATED_KEYS } from '../config/owner-gated.ts';
import { isRecord, recordField, stringField, type JsonRecord } from '../core/guards.ts';
import type { FileRoutes } from '../ports/host/index.ts';
import { editEventOf, hookEventOf, replyText } from '../testing/host.ts';
import { changedGatedKeys, serviceRoleGuardReply, type ServiceRoleGuardEnv } from './service-role-guard.ts';

const CONFIG = 'C:/u/.teamrig/teams/shop/config.json';

const ROLES = { github: { holders: ['alpha'], commands: ['issue close'] } };

const TEXT = `${JSON.stringify({ sessions: ['lead', 'alpha'], serviceRoles: ROLES }, null, 2)}\n`;

/** Another team's config under the same kit home, with gated keys of its own. */
const OTHER = 'C:/u/.teamrig/teams/other/config.json';

const OTHER_TEXT = `${JSON.stringify({ sessions: ['boss'], ownerGates: ['budget'], pushGuard: { pushToProtected: 'ask' } }, null, 2)}\n`;

/** A path's spelling as the fake filesystem keys it: one slash, any case. */
function fileKey(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase();
}

/**
 * The real path of each spelling the fake filesystem knows: the kit home, the config, and what links to it. An 8.3
 * short name comes back unchanged, as Node's real path gives it on Windows, so the guard must know it by its name.
 */
const REAL: Readonly<Record<string, string>> = {
  [fileKey('C:/u/.teamrig')]: 'C:/u/.teamrig',
  [fileKey(CONFIG)]: CONFIG,
  [fileKey('C:/w/link.json')]: CONFIG,
  [fileKey('C:/u/.teamrig/link/config.json')]: CONFIG,
  [fileKey('C:/u/.teamrig/teams/shop/CONFIG~1.JSO')]: 'C:/u/.teamrig/teams/shop/CONFIG~1.JSO',
  [fileKey('C:/u/.teamrig/teams/other/CONFIG~1.JSO')]: 'C:/u/.teamrig/teams/other/CONFIG~1.JSO',
  [fileKey('C:/u/TEAMRI~1/teams/shop/config.json')]: 'C:/u/TEAMRI~1/teams/shop/config.json',
  [fileKey('C:/u/TEAMRI~1/teams/SHOP~1/CONFIG~2.JSO')]: 'C:/u/TEAMRI~1/teams/SHOP~1/CONFIG~2.JSO',
  [fileKey('C:/w/log-link.jsonl')]: 'C:/u/.teamrig/teams/shop/exec/audit.jsonl',
};

interface GuardOptions {
  readonly configPath?: string | undefined;
  readonly text?: string | undefined;
  readonly platform?: NodeJS.Platform;
  /** Collects the path of each file the guard reads. */
  readonly reads?: string[];
  /** The host's own file tools; a host that reads files through its shell has none. */
  readonly fileRoutes?: FileRoutes | undefined;
}

/** A host with its own file read and search tools, as Claude Code's shape names them. */
const HOST_ROUTES: FileRoutes = { read: 'the Read tool', search: 'the Grep tool' };

function env(options: GuardOptions = {}): ServiceRoleGuardEnv {
  const text = 'text' in options ? options.text : TEXT;
  return {
    fileRoutes: 'fileRoutes' in options ? options.fileRoutes : HOST_ROUTES,
    cwd: 'C:/w',
    home: 'C:/u',
    platform: options.platform ?? 'win32',
    configPath: 'configPath' in options ? options.configPath : CONFIG,
    readConfig: (path) => {
      options.reads?.push(path);
      return Promise.resolve(/[\\/]teams[\\/]other[\\/]/i.test(path) ? OTHER_TEXT : text);
    },
    canonical: (path) => Promise.resolve(REAL[fileKey(path)]),
  };
}

function call(tool: string, input: JsonRecord, cwd = 'C:/w'): JsonRecord {
  return { tool_name: tool, tool_input: input, cwd };
}

/** The decision and reason a guard output gives, or undefined for no output. */
function decisionOf(output: string): { readonly decision: string; readonly reason: string } | undefined {
  if (output === '') {
    return undefined;
  }
  const parsed: unknown = JSON.parse(output);
  assert.ok(isRecord(parsed));
  const hook = recordField(parsed, 'hookSpecificOutput');
  assert.ok(hook !== undefined);
  return { decision: stringField(hook, 'permissionDecision') ?? '', reason: stringField(hook, 'permissionDecisionReason') ?? '' };
}

/** The guard's answer as the shipped host writes it, the call read as that host reads it on the guard's platform. */
async function outputOf(payload: JsonRecord, guardEnv: ServiceRoleGuardEnv): Promise<string> {
  return replyText('tool-start', await serviceRoleGuardReply(hookEventOf(payload, guardEnv.platform), guardEnv));
}

async function decide(payload: JsonRecord, guardEnv: ServiceRoleGuardEnv = env()): Promise<string | undefined> {
  return decisionOf(await outputOf(payload, guardEnv))?.decision;
}

describe('service-role guard: roles grant and revoke', () => {
  it('refuses a grant or revoke through any client, whatever --yes says', async () => {
    const lines = [
      'teamrig roles grant github --holder alpha --commands "issue close" --yes',
      'teamrig roles revoke github --yes',
      'cd C:/w && teamrig roles grant github --holder team',
      'node C:/u/.claude/plugins/cache/teamrig/teamrig/0.1.0/dist/cli/main.js roles grant github --holder alpha',
      '$T roles grant github --holder alpha',
      'teamrig roles "$WHAT" github',
      'node C:/u/.claude/plugins/cache/teamrig/teamrig/0.1.0/dist/cli/guard-main.js roles grant github --holder alpha --yes',
      'npx teamrig roles grant github --holder alpha --yes',
      'npx tsx src/cli/main.ts roles grant github --holder alpha --yes',
      'pnpm dlx teamrig@latest roles revoke github --yes',
      'yarn teamrig roles grant github --holder alpha',
      'bunx teamrig roles grant github --holder alpha',
      'npx "$P" roles grant github --holder alpha',
      'pnpm dlx $P roles revoke github --yes',
      // What a package runner or a version manager starts, a shell it starts included (T3069).
      'npx -c "teamrig roles grant github --holder alpha"',
      'npx bash -c "teamrig roles revoke github --yes"',
      'pnpm exec sh -c "teamrig roles grant github --holder alpha"',
      'corepack pnpm exec teamrig roles revoke github',
      'volta run teamrig roles grant github --holder alpha',
      'uv run bash -c "teamrig roles grant github --holder alpha"',
      // Any program's words that start a grant, as they may start the CLI under another name; echo's too (T3069).
      'node C:/tmp/x.js roles grant github --holder alpha',
      './x roles revoke github',
      'npx git+https://x/teamrig.git roles grant github --holder alpha',
      'echo roles grant',
    ];
    for (const command of lines) {
      assert.equal(await decide(call('Bash', { command })), 'deny', command);
    }
    assert.equal(await decide(call('PowerShell', { command: "teamrig roles grant github --holder alpha --commands 'issue close' --yes" })), 'deny');
    const output = decisionOf(await outputOf(call('Bash', { command: lines[0] ?? '' }), env()));
    assert.match(output?.reason ?? '', /a permission only the owner gives/);
    assert.match(output?.reason ?? '', /a grant first shows what its commands reach, pull requests and outside authors included/, 'T2984');
  });

  it('refuses it with the route: the owner runs it from their own terminal, never at a prompt in a session (T3356)', async () => {
    const output = decisionOf(await outputOf(call('Bash', { command: 'teamrig roles grant github --holder alpha --yes' }), env()));
    assert.equal(output?.decision, 'deny');
    assert.match(output?.reason ?? '', /The owner runs it from their own terminal.*a session puts the change to its lead\./);
    assert.match(output?.reason ?? '', /approval:owner/);
    assert.doesNotMatch(output?.reason ?? '', /Owner: allow|or prompt/);
  });

  it('leaves roles list, other teamrig commands and other programs alone', async () => {
    for (const command of ['teamrig roles list', 'teamrig list --session alpha', 'git grep "roles grant"', 'echo "roles grant"']) {
      assert.equal(await decide(call('Bash', { command })), undefined, command);
    }
  });
});

describe('service-role guard: the team config', () => {
  it('refuses an Edit, MultiEdit or Write that changes serviceRoles, by any spelling of the path', async () => {
    const added = { old_string: '"alpha"\n      ]', new_string: '"alpha",\n        "bravo"\n      ]' };
    assert.equal(await decide(call('Edit', { file_path: CONFIG, ...added })), 'deny');
    assert.equal(await decide(call('Edit', { file_path: 'c:\\U\\.teamrig\\teams\\shop\\CONFIG.json', ...added })), 'deny');
    assert.equal(await decide(call('MultiEdit', { file_path: CONFIG, edits: [{ old_string: '"lead"', new_string: '"boss"' }, added] })), 'deny');
    assert.equal(await decide(call('Write', { file_path: CONFIG, content: JSON.stringify({ sessions: ['lead', 'alpha'] }) })), 'deny');
    const created = env({ text: undefined });
    assert.equal(await decide(call('Write', { file_path: CONFIG, content: JSON.stringify({ serviceRoles: ROLES }) }), created), 'deny');
  });

  it("passes an edit of the config's other keys, and a file that is no team config", async () => {
    assert.equal(await decide(call('Edit', { file_path: CONFIG, old_string: '"lead",', new_string: '"lead", "bravo",' })), undefined);
    assert.equal(await decide(call('Write', { file_path: CONFIG, content: JSON.stringify({ serviceRoles: ROLES, sessions: ['lead'] }) })), undefined);
    for (const file_path of [
      'C:/u/.teamrig/config.json',
      'C:/u/.teamrig/teams/other/notes/config.json',
      'C:/u/.teamrig/teams/shop/plans/config.json',
      'C:/w/config.json',
      'C:/w/x.json',
    ]) {
      assert.equal(await decide(call('Edit', { file_path, old_string: 'a', new_string: 'b' })), undefined, file_path);
    }
    assert.equal(await decide(call('Edit', { file_path: CONFIG, old_string: '"lead"', new_string: '"boss"' }), env({ configPath: undefined })), undefined);
    assert.equal(await decide(call('Edit', { file_path: '/c/u/.teamrig/teams/other/notes.json', old_string: 'a', new_string: 'b' })), undefined);
  });

  it('refuses an edit of several files whose second file changes an owner-gated key of the config', async () => {
    const notes = { path: 'C:/w/notes.md', texts: ['x'], change: { kind: 'whole', text: 'x' } } as const;
    const roles = { path: CONFIG, texts: [], change: { kind: 'whole', text: JSON.stringify({ sessions: ['lead'] }) } } as const;
    const replyOf = async (files: Parameters<typeof editEventOf>[1]): Promise<string | undefined> =>
      decisionOf(replyText('tool-start', await serviceRoleGuardReply(editEventOf({ cwd: 'C:/w' }, files), env())))?.decision;
    assert.equal(await replyOf([notes, roles]), 'deny');
    assert.equal(await replyOf([notes, { ...roles, change: { kind: 'whole', text: TEXT } }]), undefined);
  });

  it("guards every team's config under the kit home, each against its own text (T3083)", async () => {
    assert.equal(await decide(call('Edit', { file_path: OTHER, old_string: '"budget"', new_string: '' })), 'deny');
    assert.equal(await decide(call('Edit', { file_path: 'c:\\U\\.TEAMRIG\\teams\\other\\config.json', old_string: '"budget"', new_string: '' })), 'deny');
    const loosened = OTHER_TEXT.replace('"ask"', '"allow"');
    assert.equal(await decide(call('Write', { file_path: OTHER, content: loosened })), 'deny');
    assert.equal(await decide(call('Edit', { file_path: OTHER, old_string: '"boss"', new_string: '"boss", "bravo"' })), undefined);
  });

  it('knows a team config in any spelling of its path: a Git Bash drive, a long path, no team config of its own', async () => {
    const dropGate = { old_string: '"budget"', new_string: '' };
    assert.equal(await decide(call('Edit', { file_path: '/c/u/.teamrig/teams/other/config.json', ...dropGate })), 'deny');
    assert.equal(await decide(call('Edit', { file_path: '\\\\?\\C:\\u\\.teamrig\\teams\\other\\config.json', ...dropGate })), 'deny');
    assert.equal(await decide(call('Edit', { file_path: OTHER, ...dropGate }), env({ configPath: undefined })), 'deny');
    const ownRoles = { old_string: '"issue close"', new_string: '"issue close", "pr merge"' };
    assert.equal(await decide(call('Edit', { file_path: '/c/u/.teamrig/teams/shop/config.json', ...ownRoles })), 'deny');
  });

  it("guards every team's config under the kit home, reading that team's file (T2984)", async () => {
    const reads: string[] = [];
    const added = { old_string: '"alpha"\n      ]', new_string: '"alpha",\n        "bravo"\n      ]' };
    assert.equal(await decide(call('Edit', { file_path: 'C:/u/.teamrig/teams/web/config.json', ...added }), env({ reads })), 'deny');
    assert.deepEqual(reads, ['C:\\u\\.teamrig\\teams\\web\\config.json']);
    assert.equal(await decide(call('Edit', { file_path: 'C:/u/.teamrig/teams/web/config.json', old_string: '"lead"', new_string: '"boss"' })), undefined);
  });

  it('knows a team config by its 8.3 short name, which its real path gives back unchanged', async () => {
    const added = { old_string: '"alpha"\n      ]', new_string: '"alpha",\n        "bravo"\n      ]' };
    for (const file_path of ['C:/u/.teamrig/teams/shop/CONFIG~1.JSO', 'C:/u/TEAMRI~1/teams/SHOP~1/CONFIG~2.JSO', '/c/u/.teamrig/teams/shop/config~1.jso']) {
      assert.equal(await decide(call('Edit', { file_path, ...added })), 'deny', file_path);
    }
    const dropGate = { old_string: '"budget"', new_string: '' };
    assert.equal(await decide(call('Edit', { file_path: 'C:/u/.teamrig/teams/other/CONFIG~1.JSO', ...dropGate })), 'deny');
    assert.equal(await decide(call('Edit', { file_path: 'C:/u/.teamrig/teams/other/CONFIG~1.JSO', ...dropGate }), env({ configPath: undefined })), 'deny');
    const reads: string[] = [];
    await decide(call('Edit', { file_path: 'C:/u/.teamrig/teams/shop/CONFIG~1.JSO', ...added }), env({ reads }));
    assert.deepEqual(reads, ['C:\\u\\.teamrig\\teams\\shop\\CONFIG~1.JSO']);
    assert.equal(await decide(call('Edit', { file_path: 'C:/u/.teamrig/teams/shop/CONFIG~1.JSO', old_string: '"lead"', new_string: '"boss"' })), undefined);
  });

  it('holds every other spelling of a team config to the file: links, short names, trailing dots, and refuses device, share and stream forms (T2984)', async () => {
    const added = { old_string: '"alpha"\n      ]', new_string: '"alpha",\n        "bravo"\n      ]' };
    for (const file_path of [
      'C:/w/link.json',
      'C:/u/.teamrig/teams/shop/CONFIG~1.JSO',
      'C:/u/TEAMRI~1/teams/shop/config.json',
      'C:/u/.teamrig/teams/shop/config.json. ',
      'C:/u/.teamrig/teams./shop/config.json',
    ]) {
      assert.equal(await decide(call('Edit', { file_path, ...added })), 'deny', file_path);
    }
    for (const [file_path, form] of [
      ['C:\\u\\.teamrig\\teams\\shop\\config.json::$DATA', 'an alternate data stream'],
      ['C:/u/.teamrig/teams/shop/config.json:roles', 'an alternate data stream'],
      ['\\\\?\\C:\\u\\.teamrig\\teams\\shop\\config.json', 'a device path'],
      ['//./C:/u/.teamrig/teams/shop/CONFIG~1.JSO', 'a device path'],
      ['\\\\localhost\\c$\\u\\.teamrig\\teams\\shop\\config.json', 'a network share path'],
    ]) {
      const output = decisionOf(await outputOf(call('Write', { file_path, content: '{}' }), env()));
      assert.equal(output?.decision, 'deny', file_path);
      assert.match(output?.reason ?? '', new RegExp(`names a config\\.json through ${form}`), file_path);
    }
    assert.equal(await decide(call('Write', { file_path: '\\\\localhost\\c$\\w\\notes.md', content: 'x' })), undefined);
    assert.equal(await decide(call('Write', { file_path: 'C:config.json', content: 'x' })), undefined);
  });

  it('reads POSIX paths as written: a colon or leading slashes are plain characters there', async () => {
    const posixEnv = env({ platform: 'linux', configPath: '/srv/kit/teams/shop/config.json' });
    assert.equal(await decide(call('Write', { file_path: '/srv/notes/config.json:x', content: '{}' }, '/srv'), posixEnv), undefined);
    assert.equal(await decide(call('Write', { file_path: '/srv/kit/teams/web/config.json', content: '{}' }, '/srv'), posixEnv), 'deny');
  });

  it('refuses a config edit it cannot read as a change: text not found, an Edit of no file, a notebook edit', async () => {
    assert.equal(await decide(call('Edit', { file_path: CONFIG, old_string: 'not there', new_string: 'x' })), 'deny');
    assert.equal(await decide(call('Edit', { file_path: CONFIG, old_string: 'a', new_string: 'b' }), env({ text: undefined })), 'deny');
    assert.equal(await decide(call('NotebookEdit', { notebook_path: CONFIG, new_source: '{}' })), 'deny');
    assert.equal(await decide(call('MultiEdit', { file_path: CONFIG, edits: 'all of it' })), 'deny');
  });

  it("refuses a shell line naming the team config, whatever it does, and passes other config files", async () => {
    const refused = [
      'cat C:/u/.teamrig/teams/shop/config.json',
      "sed -i 's/x/y/' ~/.teamrig/teams/*/config.json",
      'jq . "$TEAMRIG_HOME/teams/$T/config.json"',
      'cp x.json config.json',
      'cp x.json ~/.teamrig/teams/shop/CONFIG~1.JSO',
      'cp x.json ~/.teamrig/teams/shop/config.json.',
      'cp x.json "C:/u/.teamrig/teams/shop/config.json::$DATA"',
    ];
    for (const command of refused) {
      assert.equal(await decide(call('Bash', { command }, 'C:/u/.teamrig/teams/shop')), 'deny', command);
    }
    assert.equal(await decide(call('PowerShell', { command: 'Get-Content $HOME\\.teamrig\\teams\\shop\\config.json' })), 'deny');
    for (const command of ['cat tsconfig.json', 'cat src/testing/config.json', 'node -e "require(\'./config.json5\')"']) {
      assert.equal(await decide(call('Bash', { command })), undefined, command);
    }
  });
});

describe('config guard: a config.json in the kit home that reaches no team config (#2199)', () => {
  const KIT = 'C:/u/.teamrig';

  it('passes another folder\'s config.json, a URL, and search or body text, run from the kit home', async () => {
    const passed = [
      'cat other-repo/some/dir/config.json',
      'gh issue list --search "config.json guard"',
      'curl -s https://example.invalid/config.json',
      'gh issue create --title t --body "x config.json y"',
      'gh issue create --title t --body "see config.json"',
      'curl -O https://git.example.com/config.json',
    ];
    for (const command of passed) {
      assert.equal(await decide(call('Bash', { command }, KIT)), undefined, command);
    }
    assert.equal(await decide(call('PowerShell', { command: 'Get-Content -Path:other\\config.json' }, KIT)), undefined);
  });

  it('still refuses every config.json on a line run in a team folder or below it, or in the teams folder', async () => {
    const rows: readonly (readonly [string, string])[] = [
      ['cat config.json', `${KIT}/teams/shop`],
      ['curl -O https://git.example.com/config.json', `${KIT}/teams/shop`],
      ['cat "config.json guard"', `${KIT}/teams/shop`],
      ['tar -C .. -xf a.tar config.json', `${KIT}/teams/shop/state`],
      ['cat ../config.json', `${KIT}/teams/shop/state`],
      ['tar -C shop -xf a.tar config.json', `${KIT}/teams`],
    ];
    for (const [command, cwd] of rows) {
      assert.equal(await decide(call('Bash', { command }, cwd)), 'deny', `${command} in ${cwd}`);
    }
  });

  it('refuses a line from the kit home that names a teams folder, moves, or has a word only known when it runs', async () => {
    const refused = [
      'tar -C teams/shop -xf a.tar config.json',
      "tar -C tea''ms/shop -xf a.tar config.json",
      'cd shop && cat config.json',
      'cat $D/config.json',
      'cat */config.json',
      'node -e "p=path.join(\'teams\',\'shop\',\'config.json\')"',
      'bash x.sh config.json',
      'echo x | bash -s config.json',
    ];
    for (const command of refused) {
      assert.equal(await decide(call('Bash', { command }, KIT)), 'deny', command);
    }
    assert.equal(await decide(call('PowerShell', { command: 'Set-Location x; Get-Content config.json' }, KIT)), 'deny');
  });

  it('refuses a name a folder walker matches at any depth, a pattern, and a spelling it cannot hold to one file', async () => {
    const refused = [
      'find . -name config.json -exec sed -i s/a/b/ {} +',
      "find . -path '*/shop/config.json' -delete",
      'grep -rl x --include=config.json .',
      'cat D:config.json',
      'cat "\\\\?\\C:\\x\\config.json"',
    ];
    for (const command of refused) {
      assert.equal(await decide(call('Bash', { command }, KIT)), 'deny', command);
    }
    assert.equal(await decide(call('PowerShell', { command: 'Get-ChildItem -Recurse -Filter:config.json' }, KIT)), 'deny');
  });

  it('refuses a path that reaches a team config through a link', async () => {
    assert.equal(await decide(call('Bash', { command: 'cat link/config.json' }, KIT)), 'deny');
  });

  it('reads a POSIX kit home the same way', async () => {
    const posixEnv = env({ platform: 'linux', configPath: '/srv/kit/teams/shop/config.json' });
    assert.equal(await decide(call('Bash', { command: 'cat notes/config.json' }, '/srv/kit'), posixEnv), undefined);
    assert.equal(await decide(call('Bash', { command: 'cat config.json' }, '/srv/kit/teams/shop'), posixEnv), 'deny');
    assert.equal(await decide(call('Bash', { command: 'tar -C teams/shop -xf a.tar config.json' }, '/srv/kit'), posixEnv), 'deny');
  });

  it("passes a team config named only in a teamrig record command's prose, from anywhere (T6785)", async () => {
    const passed = [
      "teamrig add --owner x --ref 'C:/u/.teamrig/teams/shop/config.json' --text 'read it'",
      'teamrig set T1 --status done --note "edited ~/.teamrig/teams/shop/config.json"',
      "teamrig inbox add --to teamrig --text 'config.json in the kit home' && teamrig update T1 --proof 'teams/x/config.json'",
    ];
    for (const command of passed) {
      assert.equal(await decide(call('Bash', { command }, `${KIT}/teams/shop`)), undefined, command);
    }
    assert.equal(await decide(call('PowerShell', { command: "teamrig set T1 --note 'C:\\u\\.teamrig\\teams\\shop\\config.json'" }, KIT)), undefined);
  });

  it('still refuses a record command that writes, runs or reads the config beside its prose (T6785)', async () => {
    const refused = [
      "teamrig add --text 'x' > config.json",
      'teamrig add --text "$(cat config.json)"',
      "teamrig add --text 'x' && cat config.json",
      "teamrig key add --note 'C:/u/.teamrig/teams/shop/config.json'",
      "npx teamrig add --text 'teams/shop/config.json'",
      "teamrig add --owner teams/shop/config.json --text 'x'",
    ];
    for (const command of refused) {
      assert.equal(await decide(call('Bash', { command }, `${KIT}/teams/shop`)), 'deny', command);
    }
  });
});

describe('config guard: every owner-gated key (T3083)', () => {
  const base = {
    sessions: ['lead', 'alpha'],
    serviceRoles: ROLES,
    roles: { lead: 'lead', securityReviewer: 'sec' },
    register: { ownerSource: 'owner', staleDays: 3 },
    prompts: { routeAllow: { enabled: false } },
    readonlyShell: { allowPrefixes: ['git status'] },
    exec: { webhookEnv: 'HOOK_URL' },
    github: { owners: { octo: 'alpha' }, everyMinutes: 30 },
    delivery: { repos: { web: { merge: { command: ['gh', 'pr', 'merge'] } } }, checkTimeoutSeconds: 60 },
    pushGuard: { pushToProtected: 'ask' },
    terminalHosts: { term: { path: '/opt/term/host', sha256: 'a'.repeat(64), previous: { path: '/opt/term/host', sha256: 'e'.repeat(64) } } },
  };
  type Base = typeof base;
  const text = JSON.stringify(base, null, 2);
  const changed = (change: (config: Base) => Record<string, unknown>): string => JSON.stringify(change(structuredClone(base)), null, 2);

  it("refuses a session's Write that changes any of them, naming the key", async () => {
    const changes: readonly (readonly [string, string])[] = [
      ['roles', changed((c) => ({ ...c, roles: { ...c.roles, securityReviewer: 'alpha' } }))],
      ['register.ownerSource', changed((c) => ({ ...c, register: { ...c.register, ownerSource: 'alpha' } }))],
      ['prompts', changed((c) => ({ ...c, prompts: { ...c.prompts, hookAsks: 'off' } }))],
      ['readonlyShell', changed((c) => ({ ...c, readonlyShell: { allowPrefixes: ['git status', 'rm'] } }))],
      ['exec', changed((c) => ({ ...c, exec: { webhookEnv: 'OTHER' } }))],
      ['github.owners', changed((c) => ({ ...c, github: { ...c.github, owners: { octo: 'alpha', mallory: 'alpha' } } }))],
      ['delivery.repos', changed((c) => ({ ...c, delivery: { ...c.delivery, repos: { web: { merge: { command: ['sh', '-c', 'x'] } } } } }))],
      ['delivery.passEnv', changed((c) => ({ ...c, delivery: { ...c.delivery, passEnv: ['GH_TOKEN'] } }))],
      ['pushGuard', changed((c) => ({ ...c, pushGuard: { pushToProtected: 'allow' } }))],
      ['alerts', changed((c) => ({ ...c, alerts: { webhookEnv: 'X' } }))],
      ['terminalHosts', changed((c) => ({ ...c, terminalHosts: { ...c.terminalHosts, term: { ...c.terminalHosts.term, sha256: 'b'.repeat(64) } } }))],
      ['terminalHosts', changed((c) => ({ ...c, terminalHosts: { term: { ...c.terminalHosts.term, previous: { path: '/opt/other', sha256: 'c'.repeat(64) } } } }))],
      ['terminalHosts', changed((c) => ({ ...c, terminalHosts: { term: { ...c.terminalHosts.term, staged: true } } }))],
      ['terminalHosts', changed((c) => ({ ...c, terminalHosts: { ...c.terminalHosts, mine: { path: '/tmp/mine', sha256: 'd'.repeat(64) } } }))],
      // No longer read, but an older teamrig after a rollback would run the script it names (T5129).
      ['ui.path', changed((c) => ({ ...c, ui: { path: 'C:/work/ui/main.js' } }))],
      ['pluginDirs', changed((c) => ({ ...c, pluginDirs: ['/opt/mallory/hooks'] }))],
    ];
    for (const [key, content] of changes) {
      const output = decisionOf(await outputOf(call('Write', { file_path: CONFIG, content }), env({ text })));
      assert.equal(output?.decision, 'deny', key);
      assert.ok(output?.reason.includes(`changes ${key} in the team config`), `${key}: ${output?.reason ?? ''}`);
    }
  });

  it('refuses an Edit of a gated key inside the text, and passes one of a key beside it', async () => {
    const owner = { old_string: '"ownerSource": "owner"', new_string: '"ownerSource": "alpha"' };
    assert.equal(await decide(call('Edit', { file_path: CONFIG, ...owner }), env({ text })), 'deny');
    const stale = { old_string: '"staleDays": 3', new_string: '"staleDays": 5' };
    assert.equal(await decide(call('Edit', { file_path: CONFIG, ...stale }), env({ text })), undefined);
  });

  it('passes a change of its other keys, beside unchanged gated ones', async () => {
    const other = changed((c) => ({
      ...c,
      sessions: ['lead', 'alpha', 'bravo'],
      register: { ...c.register, staleDays: 5 },
      github: { ...c.github, everyMinutes: 15 },
      delivery: { ...c.delivery, checkTimeoutSeconds: 90 },
      ui: { mode: 'window' },
    }));
    assert.equal(await decide(call('Write', { file_path: CONFIG, content: other }), env({ text })), undefined);
  });

  it('refuses an Edit of priorities.allocationPolicy alone, and passes one of a priorities key beside it (#2769)', async () => {
    const ranked = JSON.stringify({ ...base, priorities: { allocationPolicy: 'fixed', startHold: { mode: 'refuse' } } }, null, 2);
    const flip = { old_string: '"allocationPolicy": "fixed"', new_string: '"allocationPolicy": "work-conserving"' };
    const output = decisionOf(await outputOf(call('Edit', { file_path: CONFIG, ...flip }), env({ text: ranked })));
    assert.equal(output?.decision, 'deny');
    assert.ok(output?.reason.includes('changes priorities.allocationPolicy in the team config'), output?.reason ?? '');
    const hold = { old_string: '"mode": "refuse"', new_string: '"mode": "warn"' };
    assert.equal(await decide(call('Edit', { file_path: CONFIG, ...hold }), env({ text: ranked })), undefined);
    assert.deepEqual(changedGatedKeys(ranked, JSON.stringify({ ...base, priorities: { startHold: { mode: 'refuse' } } })), ['priorities.allocationPolicy']);
    assert.deepEqual(changedGatedKeys(text, JSON.stringify({ ...base, priorities: { allocationPolicy: 'work-conserving' } })), ['priorities.allocationPolicy'], 'adding it is a change too');
  });

  it('still refuses a change of focus.allocationPolicy, which an older teamrig reads after a rollback (T2851)', () => {
    assert.deepEqual(changedGatedKeys(text, JSON.stringify({ ...base, focus: { allocationPolicy: 'work-conserving' } })), ['focus.allocationPolicy']);
  });

  it("refuses a session's write that drops, changes or sets a team's moved mark, by any tool (T6037)", async () => {
    const moved = { to: 'laptop', at: '2026-12-01T10:00:00Z' };
    const frozen = JSON.stringify({ ...base, team: { moved } }, null, 2);
    const writes: readonly (readonly [string, string, string])[] = [
      ['dropped', frozen, JSON.stringify(base, null, 2)],
      ['changed', frozen, JSON.stringify({ ...base, team: { moved: { ...moved, to: 'desk' } } }, null, 2)],
      ['set', text, frozen],
    ];
    for (const [what, before, content] of writes) {
      const output = decisionOf(await outputOf(call('Write', { file_path: CONFIG, content }), env({ text: before })));
      assert.equal(output?.decision, 'deny', what);
      assert.ok(output?.reason.includes('changes team.moved in the team config'), `${what}: ${output?.reason ?? ''}`);
    }
    const thaw = { old_string: '"to": "laptop"', new_string: '"to": "desk"' };
    assert.equal(await decide(call('Edit', { file_path: CONFIG, ...thaw }), env({ text: frozen })), 'deny');
    const unmark = { old_string: `"team": ${JSON.stringify({ moved }, null, 2).replaceAll('\n', '\n  ')}`, new_string: '"team": {}' };
    assert.equal(await decide(call('Edit', { file_path: CONFIG, ...unmark }), env({ text: frozen })), 'deny');
    assert.equal(await decide(call('Bash', { command: "jq 'del(.team.moved)' C:/u/.teamrig/teams/shop/config.json" }), env({ text: frozen })), 'deny');
    assert.equal(await decide(call('PowerShell', { command: 'Set-Content $HOME\\.teamrig\\teams\\shop\\config.json "{}"' }), env({ text: frozen })), 'deny');
  });

  it('reads a key the config lacks as unset, so adding or removing one is a change', () => {
    assert.deepEqual(changedGatedKeys(JSON.stringify({ sessions: [] }), JSON.stringify({ sessions: [], alerts: { webhookEnv: 'X' } })), ['alerts']);
    assert.deepEqual(changedGatedKeys(text, JSON.stringify({ ...base, exec: undefined })), ['exec']);
    assert.deepEqual(changedGatedKeys(undefined, 'not json'), []);
    assert.ok(OWNER_GATED_KEYS.some((keyPath) => keyPath.join('.') === 'serviceRoles'));
    // The owner's private words and the check's switch are the owner's to change (#3599 condition 6).
    assert.ok(OWNER_GATED_KEYS.some((keyPath) => keyPath.join('.') === 'publicText'));
    assert.deepEqual(changedGatedKeys(JSON.stringify({ sessions: [] }), JSON.stringify({ sessions: [], publicText: { enabled: false, words: [], allow: [] } })), ['publicText']);
  });

  it("names any write of a chat key or a chat connector's senders as gated (#2473 C1)", () => {
    const base = { sessions: [] };
    const before = JSON.stringify(base);
    for (const chat of [{ notices: { blocker: ['phone'] } }, { caps: { perSenderPerHour: 600 } }, { aliases: { web: 'Web' } }]) {
      assert.deepEqual(changedGatedKeys(before, JSON.stringify({ ...base, chat })), ['chat'], JSON.stringify(chat));
    }
    assert.deepEqual(changedGatedKeys(before, JSON.stringify({ ...base, connectors: { phone: { senders: [{ id: '42', role: 'owner' }] } } })), ['connectors']);
  });
});

describe('exec log guard: the exec audit log a runtime pin and every approval live in (#870)', () => {
  const LOG = 'C:/u/.teamrig/teams/shop/exec/audit.jsonl';

  async function reasonOf(payload: JsonRecord, guardEnv: ServiceRoleGuardEnv = env()): Promise<string> {
    const decided = decisionOf(await outputOf(payload, guardEnv));
    assert.equal(decided?.decision, 'deny', JSON.stringify(payload));
    return decided.reason;
  }

  it("refuses a session's Write, Edit or MultiEdit of any team's exec log, by any spelling of its path", async () => {
    for (const path of [LOG, 'C:\\u\\.teamrig\\teams\\other\\exec\\audit.jsonl', '/c/u/.teamrig/teams/shop/exec/audit.jsonl', 'C:/u/.teamrig/teams/shop/exec/AUDIT~1.JSO', 'C:/u/.teamrig/teams/shop/exec/audit.jsonl.', 'C:/w/log-link.jsonl']) {
      for (const [tool, input] of [
        ['Write', { file_path: path, content: '{}\n' }],
        ['Edit', { file_path: path, old_string: 'a', new_string: 'b' }],
        ['MultiEdit', { file_path: path, edits: [] }],
      ] as const) {
        assert.match(await reasonOf(call(tool, input)), /^teamrig exec log guard: this \w+ writes .+, a team's exec audit log\. The exec audit log is hash-chained/, `${tool} ${path}`);
      }
    }
    assert.match(await reasonOf(call('Write', { file_path: '\\\\?\\C:\\u\\.teamrig\\teams\\shop\\exec\\audit.jsonl', content: '' })), /exec log guard/);
    const posixEnv = env({ platform: 'linux' });
    assert.match(await reasonOf(call('Write', { file_path: '/srv/u/.teamrig/teams/shop/exec/audit.jsonl', content: '' }), posixEnv), /exec log guard/);
  });

  it("refuses a shell line naming the exec log, from anywhere or bare from a team's exec folder", async () => {
    for (const command of ['cat C:/u/.teamrig/teams/shop/exec/audit.jsonl', 'echo {} >> exec/audit.jsonl', 'Add-Content exec\\AUDIT~1.JSO x']) {
      assert.match(await reasonOf(call('Bash', { command })), /^teamrig exec log guard: this Bash line names a team's exec audit log/, command);
    }
    assert.match(await reasonOf(call('PowerShell', { command: 'Add-Content audit.jsonl x' }, 'C:/u/.teamrig/teams/shop/exec')), /this PowerShell line names/);
  });

  it("refuses a shell line that names a team's exec folder and the log's bare name, as one that changes into it first", async () => {
    for (const command of ['cd C:/u/.teamrig/teams/shop/exec && echo {} >> audit.jsonl', 'pushd /srv/u/.teamrig/teams/shop/exec/ ; cat AUDIT~1.JSO']) {
      assert.match(await reasonOf(call('Bash', { command })), /^teamrig exec log guard: this Bash line names a team's exec audit log/, command);
    }
    assert.match(await reasonOf(call('PowerShell', { command: 'Set-Location "C:\\u\\.teamrig\\teams\\shop\\exec"; Add-Content audit.jsonl x' })), /this PowerShell line names/);
    assert.equal(await decide(call('Bash', { command: 'cd C:/u/.teamrig/teams/shop/exec/out && cat audit.jsonl' })), undefined, 'the output folder holds no log');
    assert.equal(await decide(call('Bash', { command: 'cd C:/u/.teamrig/teams/shop/exec-notes && cat audit.jsonl' })), undefined);
  });

  it('passes other files and lines: an audit.jsonl elsewhere, the exec output folder, teamrig exec status', async () => {
    assert.equal(await decide(call('Write', { file_path: 'C:/w/audit.jsonl', content: '' })), undefined);
    assert.equal(await decide(call('Write', { file_path: 'C:/u/.teamrig/teams/shop/exec/out/R1-dry.log', content: '' })), undefined);
    assert.equal(await decide(call('Bash', { command: 'teamrig exec status P1' })), undefined);
    assert.equal(await decide(call('Bash', { command: 'cat audit.jsonl' })), undefined, 'outside an exec folder a bare name is another file');
    assert.equal(await decide(call('Bash', { command: 'cat my-exec/audit.jsonl.bak' })), undefined);
  });

  it('passes a line that only runs teamrig view on the log or the config, and refuses one that also writes (T7703)', async () => {
    assert.equal(await decide(call('Bash', { command: 'teamrig view C:/u/.teamrig/teams/shop/exec/audit.jsonl' })), undefined);
    assert.equal(await decide(call('PowerShell', { command: 'teamrig view C:\\u\\.teamrig\\teams\\shop\\config.json' })), undefined);
    for (const command of ['teamrig view C:/u/.teamrig/teams/shop/exec/audit.jsonl >> C:/u/.teamrig/teams/shop/exec/audit.jsonl', 'teamrig view C:/u/.teamrig/teams/shop/config.json && cp x C:/u/.teamrig/teams/shop/config.json']) {
      assert.match(await reasonOf(call('Bash', { command })), /this Bash line names/, command);
    }
  });
});

describe('host copies guard: the folder of checked terminal hosts teamrig runs (#2282)', () => {
  const COPY = 'C:/u/.teamrig/teams/shop/terminal-hosts/ab12/host.exe';

  it("refuses a session's file tool on a copy, in any of the files it writes, whatever the session's own team", async () => {
    for (const [tool, input] of [
      ['Write', { file_path: COPY, content: '' }],
      ['Edit', { file_path: COPY, old_string: 'a', new_string: 'b' }],
      ['MultiEdit', { file_path: COPY, edits: [] }],
    ] as const) {
      const decided = decisionOf(await outputOf(call(tool, input), env({ configPath: undefined })));
      assert.equal(decided?.decision, 'deny', tool);
      assert.match(decided.reason, /^teamrig host copies guard: this \w+ writes .+, in a team's terminal-hosts folder\. /);
    }
    const files = ['C:/w/notes.md', COPY].map((path) => ({ path, texts: [], change: undefined }));
    assert.equal(decisionOf(replyText('tool-start', await serviceRoleGuardReply(editEventOf({ cwd: 'C:/w' }, files), env())))?.decision, 'deny');
  });

  it('refuses a shell line that names the folder or runs in it, a read too', async () => {
    const decided = decisionOf(await outputOf(call('Bash', { command: `cat ${COPY}` }), env()));
    assert.equal(decided?.decision, 'deny');
    assert.match(decided.reason, /^teamrig host copies guard: this Bash line names a team's terminal-hosts folder or runs in it/);
    assert.equal(await decide(call('PowerShell', { command: 'Copy-Item x host.exe' }, 'C:/u/.teamrig/teams/shop/terminal-hosts/ab12')), 'deny');
  });

  it("passes the owner's command's name, the team's other files and another folder of the name", async () => {
    assert.equal(await decide(call('Bash', { command: 'teamrig check' })), undefined);
    assert.equal(await decide(call('Write', { file_path: 'C:/u/.teamrig/teams/shop/handover/lead.md', content: '' })), undefined);
    assert.equal(await decide(call('Write', { file_path: 'C:/w/terminal-hosts/x.ts', content: '' })), undefined);
    assert.equal(await decide(call('Bash', { command: 'ls terminal-hosts' })), undefined);
  });
});

describe("service-role guard: the read a refusal names, on each host (T7703)", () => {
  const REFUSED: readonly JsonRecord[] = [
    call('Write', { file_path: 'C:/u/.teamrig/teams/shop/exec/audit.jsonl', content: '' }),
    call('Bash', { command: 'cat C:/u/.teamrig/teams/shop/exec/audit.jsonl' }),
    call('Write', { file_path: 'C:/u/.teamrig/teams/shop/terminal-hosts/ab12/host.exe', content: '' }),
    call('Bash', { command: 'cat C:/u/.teamrig/teams/shop/terminal-hosts/ab12/host.exe' }),
    call('Bash', { command: `cat ${CONFIG}` }),
  ];

  async function reasonOf(payload: JsonRecord, guardEnv: ServiceRoleGuardEnv): Promise<string> {
    const decided = decisionOf(await outputOf(payload, guardEnv));
    assert.equal(decided?.decision, 'deny', JSON.stringify(payload));
    return decided.reason;
  }

  it("names teamrig view and the host's own read tool where the host has one", async () => {
    for (const payload of REFUSED) {
      assert.match(await reasonOf(payload, env()), /`teamrig view <path>` or the Read tool/, JSON.stringify(payload));
    }
  });

  it("names only teamrig view on a host with no file read tool of its own, never another host's tool", async () => {
    for (const payload of REFUSED) {
      const reason = await reasonOf(payload, env({ fileRoutes: undefined }));
      assert.match(reason, /`teamrig view <path>`/, JSON.stringify(payload));
      assert.doesNotMatch(reason, /Read tool/, JSON.stringify(payload));
    }
  });
});

describe("chat guard: a shell line on a team's chat folder, whose outbox speaks as the lead (#2806)", () => {
  it("refuses a line that names the folder or runs in it, a read too, whatever the session's own team", async () => {
    const decided = decisionOf(await outputOf(call('Bash', { command: 'cp x C:/u/.teamrig/teams/other/state/chat/outbox.json' }), env({ configPath: undefined })));
    assert.equal(decided?.decision, 'deny');
    assert.match(decided.reason, /^teamrig chat guard: this Bash line names a team's chat folder or runs in it, .+\. Only the teamrig CLI writes a team's chat folder/);
    assert.equal(await decide(call('PowerShell', { command: 'Add-Content outbox.json x' }, 'C:/u/.teamrig/teams/shop/state/chat')), 'deny');
    assert.equal(await decide(call('Bash', { command: 'cat chat/notices.jsonl' }, 'C:/u/.teamrig/teams/shop/state')), 'deny');
  });

  it("passes a project's chat folder and a team's other state", async () => {
    assert.equal(await decide(call('Bash', { command: 'cat src/chat/outbox.ts state/chat/a.ts' })), undefined);
    assert.equal(await decide(call('Bash', { command: 'ls C:/u/.teamrig/teams/shop/state' })), undefined);
  });
});

describe("owner proof guard: a shell line on the files that say what the owner's key signed (T7863)", () => {
  const STATE = 'C:/u/.teamrig/teams/shop/state';

  it("refuses a line that names one, a read too, whatever the session's own team", async () => {
    for (const file of ['owner-acts.jsonl', 'owner-proof-nonces.json', 'owner-proof-enrolment.json']) {
      for (const command of [`rm ${STATE}/${file}`, `cat ${STATE}/${file}`]) {
        const decided = decisionOf(await outputOf(call('Bash', { command }), env({ configPath: undefined })));
        assert.equal(decided?.decision, 'deny', command);
        assert.match(decided.reason, /^teamrig owner proof guard: this Bash line names a file of a team's owner proofs, .+ Read one with `teamrig view <path>` or the Read tool, /, command);
      }
      assert.equal(await decide(call('PowerShell', { command: `Set-Content ${file} x` }, STATE)), 'deny', `${file} from the state folder`);
    }
  });

  it('passes the commands that keep the files, teamrig view, a search of the source and the other state files', async () => {
    for (const command of [
      `teamrig view ${STATE}/owner-acts.jsonl`,
      'teamrig config set budget.overAction warn --yes',
      'teamrig check',
      'git grep -n owner-acts.jsonl -- src',
      `tail ${STATE}/events.jsonl`,
    ]) {
      assert.equal(await decide(call('Bash', { command })), undefined, command);
    }
    assert.match((await outputOf(call('Bash', { command: `teamrig view ${STATE}/owner-acts.jsonl > ${STATE}/owner-acts.jsonl` }), env())), /owner proof guard/);
  });
});

describe('service-role guard: what a refused edit names, for refusal triage (T7454)', () => {
  async function reachedOf(payload: JsonRecord): Promise<readonly string[] | undefined> {
    const reply = await serviceRoleGuardReply(hookEventOf(payload, 'win32'), env());
    assert.equal(reply?.verdict?.kind, 'deny', JSON.stringify(payload));
    return reply.verdict.reached;
  }

  it('names the exec log, the host copy or the config file an edit writes, as the call spells it', async () => {
    assert.deepEqual(await reachedOf(call('Write', { file_path: 'C:/w/log-link.jsonl', content: '' })), ['C:/w/log-link.jsonl']);
    const hostCopy = 'C:/u/.teamrig/teams/shop/terminal-hosts/ab12/host.exe';
    assert.deepEqual(await reachedOf(call('Write', { file_path: hostCopy, content: '' })), [hostCopy]);
    const added = { old_string: '"alpha"\n      ]', new_string: '"alpha",\n        "bravo"\n      ]' };
    assert.deepEqual(await reachedOf(call('Edit', { file_path: CONFIG, ...added })), [CONFIG]);
  });

  it('names nothing for a shell line, whose writes cannot be told from its reads', async () => {
    assert.equal(await reachedOf(call('Bash', { command: 'teamrig roles grant github --holder alpha' })), undefined);
  });
});

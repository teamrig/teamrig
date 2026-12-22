import type { HostDeclaration, Support } from '../../../plugin-api/index.ts';

/** A row teamrig does not carry on OpenCode, with the reason a person reads. */
const CANNOT = (notice: string): Support => ({ kind: 'unsupported', notice });

/** A row whose port is built in a later slice: the slice names what is missing, never a silent off. */
const LATER = (what: string, slice: string): Support => ({
  kind: 'unsupported',
  notice: `${what} is not built yet: OpenCode's ${slice} slice comes later, so the person does it by hand`,
});

/** A live run that backs a row on `os`, under its heading on the proof page. */
const proof = (os: 'windows' | 'linux', heading: string, date = '2026-12-14') => ({ os, toolVersion: '2.5.1', date, evidence: `proofs/opencode.md#${heading}` });

/** Linux live proofs are skipped; a row without one says so in its notice. */
const NOT_LINUX = 'not proved on Linux';

const withLinux = (notice: string, proofs: readonly ReturnType<typeof proof>[]): string =>
  proofs.some((one) => one.os === 'linux') ? notice : `${notice}; ${NOT_LINUX}`;

/** A row the adapter serves partly, with a live proof behind the part that works. */
const PROVED_PART = (missing: string, notice: string, proofs: readonly ReturnType<typeof proof>[]): Support => ({
  kind: 'partial',
  missing,
  notice: withLinux(notice, proofs),
  proofs,
});

/** A row the adapter serves partly, with the one thing still missing and the notice a person reads. */
const PART = (missing: string, notice: string): Support => ({ kind: 'partial', missing, notice: `${notice}; ${NOT_LINUX}`, proofs: [] });

export const declaration: HostDeclaration = {
  apiVersion: '2.0.0',
  id: 'opencode',
  name: 'OpenCode',
  steps: ['host.hooks-file', 'host.skills-folder'],
  sessionVariables: {
    // OPENCODE=1 is OpenCode's own (live 2.5.1). Its shell also gets AI_AGENT=opencode, but AI_AGENT is shared across
    // vendors: Claude Code exports it into its plugin's mod too, so as a mark it took the person's typed /teamrig for
    // an agent's run (T7300).
    marks: ['OPENCODE'],
    identity: ['OPENCODE_SESSION_ID'],
  },
  // Its own instruction files and project folder at any depth, and the config files that change a session.
  repoGlobs: ['AGENTS.md', 'CLAUDE.md', '**/.opencode/**', 'opencode.json', 'opencode.jsonc'],
  manifest: {
    'rules.session-start': PROVED_PART('live tasks in the start text, and a macOS run', 'the rules and the session registration are proved on Windows and Linux; live tasks are not', [proof('windows', 'rulessession-start'), proof('linux', 'rulessession-start')]),
    'rules.instruction-files': PROVED_PART('a Linux live proof and the instructions array route', 'OpenCode reads AGENTS.md and a lone CLAUDE.md; an AGENTS.md wins over a sibling CLAUDE.md in the same folder; 2.5.1 is the minimum because a lone CLAUDE.md loads there', [proof('windows', 'rulesinstruction-files', '2026-12-21')]),
    'rules.rules-folder': PART('a rules folder route', 'OpenCode has no rules folder; point its instructions array at the files'),
    'rules.memory': CANNOT('OpenCode has no per-project memory index; team facts stay in teamrig notes and skills'),
    'rules.case-records': PART("the handover's decisions and dead ends: they show at a fresh start, which OpenCode cannot make yet (context.refresh)", 'drafts on done, confirm and drop run in the CLI; the handover capture waits on a fresh start'),
    'rules.start-size': PART('a measured cap and its live proof', "the context hook sees the whole system prompt; teamrig's part is measured, not capped yet"),
    'inbox.prompt-line': PART('a live proof that the lines reach the model at a prompt', "the prompt hook appends teamrig's lines to the admitted prompt"),
    'context.compact-hold': CANNOT("OpenCode's session.compaction can supply a summary but cannot hold the compaction"),
    'context.size': LATER('The usage and export readers', 'usage'),
    'context.refresh': PART('no size trigger (context.size) and no in-tab clear', 'a new process with no --session is the fresh start; /clear and compaction are TUI commands'),
    'hooks.pretool-guard': PROVED_PART('the shell-write closure and a replaced input object that keeps the same action and resources on a host that passes no output object', "the bridge runs teamrig's guards on tool.execute.before and permission.evaluate; a refusal inside a subagent, an explicit-allow permission.evaluate and the later-plugin rewrite mitigation are proved on Windows 2.5.1; in-place changes to the judged input and replacements that change action or resources are judged again, and the shim keeps a passed output object and compares output.args when the host gives one; on 2.5.1 the hook receives only its event, with no output object or output.args, so a replacement that keeps the same action and resources cannot be read at permission.evaluate", [proof('windows', 'hookspretool-guard', '2026-12-17')]),
    'hooks.file-guard': PROVED_PART('the shell-write closure and a live patch tool run on the free model', 'the install guard refuses a shell redirection to the guarded kit and a patch to a guarded file; a patch the reader cannot read is refused at the pre-tool step, and permission.evaluate fires for an allow-covered patch call with each hunk path', [proof('windows', 'hooksfile-guard', '2026-12-16'), proof('windows', 'permissionevaluate-firing-for-an-allow-covered-patch-call', '2026-12-17')]),
    'hooks.exec-review': CANNOT('OpenCode has no review surface, so teamrig exec stays refused'),
    'hooks.readonly-allow': PART('a live allow proof', 'read-only allow rules or effect allow are unproved on 2.5.1'),
    'hooks.ask-refuse': PART('the question tool deny proof', 'the question tool is seen; slice 3 denies it while asks are off'),
    'hooks.permission-refuse': PROVED_PART('a Linux run', 'permission.evaluate is bridged for ask; a one-shot run with a bash ask refused the call on Windows 2.5.1', [proof('windows', 'hookspermission-refuse', '2026-12-16')]),
    'hooks.output-redact': PART('a live result replacement proof', 'tool.execute.after can replace a result; the shim maps toolOutput to it, and a tool name outside the built-in switch maps to mcp__ so secret-redact runs on it, while the ten known opencode_* built-ins keep their own names'),
    'hooks.prompt-secret': PROVED_PART('a readable refusal; a secret is redacted, never refused', 'the prompt hook replaces the text; a throw is HTTP 500 and the prompt is not admitted', [proof('windows', 'hooksprompt-secret')]),
    'hooks.tool-failure': PART('a live error-text proof', 'tool.execute.after carries status and error.message'),
    'hooks.sandbox-writer': PART('a sandbox route; OpenCode documents no sandbox', 'there is no sandbox to escape, but the row waits for a live proof'),
    'permissions.deny-lines': PROVED_PART('a Linux live proof and reading OPENCODE_CONFIG_CONTENT', 'the doctor reads the legacy permission object and the v2 permissions list, counts a v2-only deny as missing, reports a deny a later rule overrides, and includes OPENCODE_CONFIG in its effective places; OPENCODE_CONFIG_CONTENT is a known gap it does not read; automode writes allow rules only, while `teamrig install` adds missing secret deny lines through the deny edit, keeping the person\'s keys, order and comments and never overriding a later allow; the edit targets the one config file holding a permission object, else the file OpenCode reads last (`opencode.jsonc` when neither does), and refuses when both `opencode.json` and `opencode.jsonc` hold one; `kit uninstall` takes out exactly the recorded lines and leaves the rules the same, so the person\'s bytes return except a string-valued key with no unused alias stays an object holding `{"*": <their value>}`', [proof('windows', 'permissionsdeny-lines', '2026-12-21')]),
    'permissions.allow-sync': PART('a live proof of the allow sync on OpenCode 2.5.1', "automode install writes only allow rules into the legacy permission object, keeping the person's order, comments and rules; a new allow that an earlier overlapping deny (wildcards and aliases included) would put after that deny is left out, never reordering the person's keys, and is named with why in automode install output and the doctor"),
    'permissions.auto-mode-routes': CANNOT("OpenCode's --auto approves every permission not denied; teamrig's launcher never passes it"),
    'sessions.open': PROVED_PART("the model and effort until the launcher can return an environment (OPENCODE_CONFIG_CONTENT), a settings file over the person's own, and a shown name", "teamrig starts the full TUI with --session and --prompt and never --auto; it passes no model or effort flag, leaving both to OpenCode, and the full TUI takes no --effort, --settings or --title flag", [proof('windows', 'sessionsopen', '2026-12-20'), proof('linux', 'sessionsopen', '2026-12-20')]),
    'sessions.resume': PROVED_PART('an effort flag and a settings file on resume', "resume uses opencode --session <id> and keeps the same id; no --auto and no effort or settings flag", [proof('windows', 'sessionsresume', '2026-12-20'), proof('linux', 'sessionsresume', '2026-12-20')]),
    'sessions.identity': PROVED_PART('the start folder, start word, session kind and forced effort', "reads the session id from OPENCODE_SESSION_ID, matching the sessionID on the hooks; OpenCode sets none of the other identity fields", [proof('windows', 'sessionsidentity', '2026-12-20'), proof('linux', 'sessionsidentity', '2026-12-20')]),
    'sessions.wake': LATER('A wake through the server API', 'wakes and errors'),
    'sessions.turn-end': CANNOT('experimental.idle is the turn end, but the checks need the transcript and usage readers of later slices'),
    'sessions.process': PART('a per-session process, since one server serves every session', 'teamrig recognises the OpenCode process and a --fork of a session; the shared server process is not tied to one session'),
    'sessions.in-tab': LATER('A TUI plugin command (2.5.1 has no teamrig in-tab command yet; `!` runs a shell line, not a plugin command)', 'TUI'),
    'sessions.carry': LATER('An in-tab refresh to carry crons, wakes, the plan or the scratchpad over (a resume keeps only the conversation)', 'TUI'),
    'sessions.effort-writeback': LATER('A route that reads the model variant (the bridge sets effort and the hook transcript to undefined, and nothing calls the export reader yet)', 'usage'),
    'tabs.title-status': LATER('A TUI footer slot', 'the TUI'),
    'tabs.waiting-state': CANNOT('OpenCode has no tab waiting-state field; a footer slot is the nearest route'),
    'tabs.memory': LATER('A server memory reading', 'usage'),
    'wake.api-retry': LATER('A bounded resend', 'wakes and errors'),
    'wake.cost': LATER('A wake cost reading', 'usage'),
    'skills.plugin': PROVED_PART('a Linux live proof', "setup skills writes teamrig's skills under the config folder's `skills/teamrig` beside the person's own skills, and OpenCode lists and loads them in a new session", [proof('windows', 'skillsplugin', '2026-12-21')]),
    'skills.team': PROVED_PART('a Linux live proof and a project skills run on this page', "the config directory's `skills/teamrig` lists teamrig's installed skill; the project's `.opencode/skills` and `.claude/skills` are discovered", [proof('windows', 'skillsteam', '2026-12-21')]),
    'skills.session-listing': PART('a per-session filter', 'session.context carries the tools and system parts, including the skill listing'),
    'helpers.start-rules': PROVED_PART('the helper rules text, not only the helper start', 'a child session runs the helper start and registers no second session; the helper rules text is not proved', [proof('windows', 'helpersstart-rules')]),
    'helpers.agent-types': PART('an agent-type converter', '.opencode/agents/*.md creates a subagent id'),
    'move.host-files': LATER('A move route', 'move'),
    'plugin.hooks-file': PROVED_PART('the guards firing from the loaded plugin', 'the generated plugin loads on Windows and Linux; the guard proof is slice 3', [proof('windows', 'pluginhooks-file'), proof('linux', 'pluginhooks-file')]),
    'plugin.hook-trust': PROVED_PART('the guards firing on a loaded plugin', 'the plugin loads with no trust step on Windows and Linux; the guard proof is slice 3', [proof('windows', 'pluginhook-trust'), proof('linux', 'pluginhook-trust')]),
    'plugin.install-update': CANNOT("OpenCode's plugin store port is not built; `teamrig setup hooks` writes teamrig's plugin directory and load stamp instead, and an unchanged rerun leaves them alone"),
    'plugin.cli-on-path': CANNOT('OpenCode loads no plugin bin folder; `teamrig install` puts `teamrig` on the user PATH through the kit launcher'),
    'budget.transcripts': PART('the caller that runs the export (lands with the usage slice) and finding sessions by transcript file', 'reads a session only from session export JSON and event lines, never opencode.db; no caller runs the export yet and transcript files are not built'),
    'budget.usage': LATER('The usage meter', 'usage'),
    'budget.model-share': LATER('The usage meter', 'usage'),
    'budget.week-reading': CANNOT('OpenCode has no week or quota reading'),
    'budget.five-hour': CANNOT('OpenCode has no five-hour window'),
    'budget.status-line': CANNOT('OpenCode has no status-line command'),
    'budget.helper-weight': LATER('The usage meter', 'usage'),
    'budget.pools': LATER('The pool reading', 'usage'),
    'budget.windows': CANNOT('OpenCode has no week or five-hour windows'),
    'budget.tuning': LATER('A fitted tuning', 'usage'),
    'errors.kinds': PART('the error classifier', 'run exits 1 on a model error and 0 on a denied tool; session.execution.failed is the event'),
    'os.windows-sessions': PART('a terminal tab and the launcher opening one', 'OpenCode sessions, hooks and resume ran on native Windows 2.5.1; opening a session in a new terminal tab is unproved'),
    'os.windows-hooks': PROVED_PART('every bridged hook refusing or rewriting, and no console window', 'the plugin and its hooks ran on Windows 2.5.1; the guard refusal is slice 3', [proof('windows', 'oswindows-hooks')]),
    'os.linux': PROVED_PART('the subagent and spaced-path hooks on Linux', 'the plugin, rules and read hooks ran in WSL2; the subagent and spaced paths are Windows-only so far', [proof('linux', 'oslinux')]),
  },
};

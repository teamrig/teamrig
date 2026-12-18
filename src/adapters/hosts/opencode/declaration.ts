import type { HostDeclaration, Support } from '../../../plugin-api/index.ts';

/** A row teamrig does not carry on OpenCode, with the reason a person reads. */
const CANNOT = (notice: string): Support => ({ kind: 'unsupported', notice });

/** A row whose port is built in a later slice: the slice names what is missing, never a silent off. */
const LATER = (what: string, slice: string): Support => ({
  kind: 'unsupported',
  notice: `${what} is not built yet: OpenCode's ${slice} slice comes later, so the person does it by hand`,
});

/** A live run that backs a row on `os`, under its heading on the proof page. */
const proof = (os: 'windows' | 'linux', heading: string) => ({ os, toolVersion: '2.5.1', date: '2026-12-14', evidence: `proofs/opencode.md#${heading}` });

/** A row the adapter serves partly, with a live proof behind the part that works. */
const PROVED_PART = (missing: string, notice: string, proofs: readonly ReturnType<typeof proof>[]): Support => ({ kind: 'partial', missing, notice, proofs });

/** A row the adapter serves partly, with the one thing still missing and the notice a person reads. */
const PART = (missing: string, notice: string): Support => ({ kind: 'partial', missing, notice, proofs: [] });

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
    'rules.instruction-files': PART('a live run on a clean config, Windows and Linux', 'OpenCode reads AGENTS.md and a lone CLAUDE.md; 2.5.1 is the minimum because a lone CLAUDE.md loads there'),
    'rules.rules-folder': PART('a rules folder route', 'OpenCode has no rules folder; point its instructions array at the files'),
    'rules.memory': CANNOT('OpenCode has no per-project memory index; team facts stay in teamrig notes and skills'),
    'rules.start-size': PART('a measured cap and its live proof', "the context hook sees the whole system prompt; teamrig's part is measured, not capped yet"),
    'inbox.prompt-line': PART('a live proof that the lines reach the model at a prompt', "the prompt hook appends teamrig's lines to the admitted prompt"),
    'context.compact-hold': CANNOT("OpenCode's session.compaction can supply a summary but cannot hold the compaction"),
    'context.size': LATER('The usage and export readers', 'usage'),
    'context.refresh': PART('the handover read at the first session.context after a fresh process', "a new process with --session is the fresh start; /clear and compaction are TUI commands"),
    'hooks.pretool-guard': PART("slice 3's live guard proof and the shell-write closure", "the bridge runs teamrig's guards on tool.execute.before; permission.evaluate is not bridged yet"),
    'hooks.file-guard': PART('the shell-write guard and its live proof', 'a shell redirection still writes a denied file; slice 3 reuses the core shell-command guard'),
    'hooks.exec-review': CANNOT('OpenCode has no review surface, so teamrig exec stays refused'),
    'hooks.readonly-allow': PART('a live allow proof', 'read-only allow rules or effect allow are unproved on 2.5.1'),
    'hooks.ask-refuse': PART('the question tool deny proof', 'the question tool is seen; slice 3 denies it while asks are off'),
    'hooks.permission-refuse': PART('the asks-off deny proof', 'permission.evaluate is not bridged yet; slice 3 denies every action while asks are off'),
    'hooks.output-redact': PART('a live result replacement proof', 'tool.execute.after can replace a result; the shim maps toolOutput to it'),
    'hooks.prompt-secret': PROVED_PART('a readable refusal; a secret is redacted, never refused', 'the prompt hook replaces the text; a throw is HTTP 500 and the prompt is not admitted', [proof('windows', 'hooksprompt-secret')]),
    'hooks.tool-failure': PART('a live error-text proof', 'tool.execute.after carries status and error.message'),
    'hooks.sandbox-writer': PART('a sandbox route; OpenCode documents no sandbox', 'there is no sandbox to escape, but the row waits for a live proof'),
    'permissions.deny-lines': LATER('The permissions writer and its doctor', 'guards'),
    'permissions.allow-sync': LATER('The allow sync', 'guards'),
    'permissions.auto-mode-routes': CANNOT("OpenCode's --auto approves every permission not denied; teamrig's launcher never passes it"),
    'sessions.open': PROVED_PART("the model and effort until the launcher can return an environment (OPENCODE_CONFIG_CONTENT), a settings file over the person's own, and a shown name", "teamrig starts the full TUI with --session and --prompt and never --auto; it passes no model or effort flag, leaving both to OpenCode, and the full TUI takes no --effort, --settings or --title flag", [proof('windows', 'sessionsopen'), proof('linux', 'sessionsopen')]),
    'sessions.resume': PROVED_PART('an effort flag and a settings file on resume', "resume uses opencode --session <id> and keeps the same id; no --auto and no effort or settings flag", [proof('windows', 'sessionsresume'), proof('linux', 'sessionsresume')]),
    'sessions.identity': PROVED_PART('the start folder, start word, session kind and forced effort', "reads the session id from OPENCODE_SESSION_ID, matching the sessionID on the hooks; OpenCode sets none of the other identity fields", [proof('windows', 'sessionsidentity'), proof('linux', 'sessionsidentity')]),
    'sessions.wake': LATER('A wake through the server API', 'wakes and errors'),
    'sessions.turn-end': CANNOT('experimental.idle is the turn end, but the checks need the transcript and usage readers of later slices'),
    'sessions.process': PART('a per-session process, since one server serves every session', 'teamrig recognises the OpenCode process and a --fork of a session; the shared server process is not tied to one session'),
    'sessions.in-tab': CANNOT('OpenCode 2.5.1 has no teamrig in-tab command yet; run teamrig from a shell, and `!` runs a shell line, not a plugin command'),
    'sessions.carry': CANNOT('OpenCode has no in-tab refresh to carry crons, wakes, the plan or the scratchpad over; a resume keeps only the conversation'),
    'sessions.effort-writeback': PART('a session-end hook to write a typed effort back', 'the model variant is read from the exported session; OpenCode has no session-end hook'),
    'tabs.title-status': LATER('A TUI footer slot', 'the TUI'),
    'tabs.waiting-state': CANNOT('OpenCode has no tab waiting-state field; a footer slot is the nearest route'),
    'tabs.memory': LATER('A server memory reading', 'usage'),
    'wake.api-retry': LATER('A bounded resend', 'wakes and errors'),
    'wake.cost': LATER('A wake cost reading', 'usage'),
    'skills.plugin': LATER('The plugin skills writer', 'install and setup'),
    'skills.team': PART('the config directory skills folder route', "the project's .opencode/skills and .claude/skills are discovered"),
    'skills.session-listing': PART('a per-session filter', 'session.context carries the tools and system parts, including the skill listing'),
    'helpers.start-rules': PROVED_PART('the helper rules text, not only the helper start', 'a child session runs the helper start and registers no second session; the helper rules text is not proved', [proof('windows', 'helpersstart-rules')]),
    'helpers.agent-types': PART('an agent-type converter', '.opencode/agents/*.md creates a subagent id'),
    'move.host-files': LATER('A move route', 'install and setup'),
    'plugin.hooks-file': PROVED_PART('the guards firing from the loaded plugin', 'the generated plugin loads on Windows and Linux; the guard proof is slice 3', [proof('windows', 'pluginhooks-file'), proof('linux', 'pluginhooks-file')]),
    'plugin.hook-trust': PROVED_PART('the guards firing on a loaded plugin', 'the plugin loads with no trust step on Windows and Linux; the guard proof is slice 3', [proof('windows', 'pluginhook-trust'), proof('linux', 'pluginhook-trust')]),
    'plugin.install-update': LATER('The plugin store and setup hosts', 'install and setup'),
    'plugin.cli-on-path': LATER('The path launcher', 'install and setup'),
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

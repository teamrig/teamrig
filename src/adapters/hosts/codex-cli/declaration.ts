import type { HostDeclaration, Support } from '../../../plugin-api/index.ts';
import { SESSION_VARIABLES } from './session-variables.ts';

/**
 * A row is unsupported on Codex CLI only while no port here serves it. A built row is supported with no proofs, built
 * but not proven live, until a live run on a real Codex is recorded as its proof; one built in part is partial and
 * names what is missing (T5559 parity audit). A built port none of whose rows says so fails portFeatureProblems.
 */
const NOT_BUILT: Support = { kind: 'unsupported', notice: 'not built for Codex CLI yet' };
const BUILT: Support = { kind: 'supported', proofs: [] };

/**
 * A row proved by the live Windows run of 2026-11-24 on Codex CLI 0.171.0-alpha.13, its record under the feature id's
 * heading in docs/proofs/codex-cli.md (a heading's anchor drops the id's dot).
 */
function provedOnWindows(feature: string): Support {
  return {
    kind: 'supported',
    proofs: [{ os: 'windows', toolVersion: '0.171.0-alpha.13', date: '2026-11-24', evidence: `proofs/codex-cli.md#${feature.replaceAll('.', '')}` }],
  };
}

function partial(missing: string): Support {
  return { kind: 'partial', missing, notice: `built for Codex CLI in part: ${missing}`, proofs: [] };
}

export const declaration: HostDeclaration = {
  apiVersion: '5.0.0',
  id: 'codex-cli',
  name: 'Codex CLI',
  sessionVariables: SESSION_VARIABLES,
  // Codex reads AGENTS.md and AGENTS.override.md from the repository root down to the working folder, and a project's
  // .codex folder (its config and hooks): each changes what a session does, whether the paths port is built or not.
  repoGlobs: ['AGENTS.md', 'AGENTS.override.md', '**/.codex/**'],
  terms: ['Codex', 'AGENTS.md', '.codex/', 'CODEX_HOME'],
  steps: ['host.hooks-file', 'host.skills-folder'],
  manifest: {
    'rules.session-start': provedOnWindows('rules.session-start'),
    'rules.instruction-files': partial("setup hooks has Codex read the team's other rules files (CLAUDE.md) after AGENTS.md, only in a trusted project and only the first a folder holds; no paths port yet"),
    'rules.rules-folder': NOT_BUILT,
    'rules.memory': NOT_BUILT,
    // The drafts are written by the CLI, and the handover's lines join the start text the session-start hook gives.
    'rules.case-records': BUILT,
    // The index and its commands are the CLI's own; what Codex keeps for a project is read through the paths port.
    'rules.recall': partial("Codex's own memory and the skills of its project folder are not read: no paths port yet"),
    'rules.start-size': partial('the AGENTS.md 32 KiB cap and the skill-listing limit are not modelled'),
    'inbox.prompt-line': provedOnWindows('inbox.prompt-line'),
    // The hook input names the rollout (transcript_path), so the hold reads its context estimate with no paths port.
    'context.compact-hold': BUILT,
    'context.size': BUILT,
    'context.refresh': partial('no size trigger (context.size) and no in-tab clear'),
    'hooks.pretool-guard': provedOnWindows('hooks.pretool-guard'),
    'hooks.file-guard': provedOnWindows('hooks.file-guard'),
    'hooks.exec-review': partial("the owner's typed in-tab review runs only in Claude Code"),
    'hooks.readonly-allow': partial('a read-only line skips the prompt only when asks are refused'),
    'hooks.ask-refuse': BUILT,
    'hooks.permission-refuse': BUILT,
    // Codex takes no replaced answer, so a result holding a secret is withheld whole by a PostToolUse block (T5569).
    'hooks.output-redact': partial('a result holding a secret is withheld whole, not redacted, and the session file may keep the raw output'),
    'hooks.prompt-secret': BUILT,
    'hooks.tool-failure': partial('Codex has no tool-failure hook; only the missing-command hint runs'),
    'hooks.sandbox-writer': BUILT,
    // The bypass sits in config.toml, not the rules file; the port's bypassFiles reads it for setup scan (T6163).
    'permissions.deny-lines': partial('command prefixes only: a read of a credential file has no Codex rule'),
    'permissions.allow-sync': BUILT,
    'permissions.auto-mode-routes': { kind: 'unsupported', notice: 'Codex CLI has no setting of routes its automatic approval reads' },
    // Codex has no flag for a settings file over the person's own or for a shown name (T6195).
    'sessions.open': partial("no settings file over the person's own, so no per-session skill listing, and no shown name"),
    'sessions.resume': partial("a resume starts with no settings file over the person's own (Codex has no flag for one), so the launch-args case is left out"),
    'sessions.identity': partial("only the session's id is told, by its mark: no start folder, start word, kind or forced effort"),
    // codex queue reaches only a tab on Codex's shared background server; any -c key but a feature switch starts it on
    // an embedded one, and Codex has no typed effort flag (T6195 slice 4; own server driver T6463).
    // The person's own config.toml can hold the pins instead, so a workspace-write start passes none (T6512).
    'sessions.wake': partial("a tab started with an effort other than the person's own Codex config's, or under workspace-write while that config.toml lacks its four [sandbox_workspace_write] lines (writable_roots = [], network_access as the team sets it, exclude_tmpdir_env_var = true, exclude_slash_tmp = true), runs outside the shared server codex queue reaches"),
    'sessions.turn-end': partial("Codex CLI writes a reply's text and each call as lines of their own, so the kit's one-line reply case is left out"),
    'sessions.process': partial("a background job's session is not read: Codex starts one with no session on its command line"),
    // Codex loads no mod into its tab, so teamrig has nothing to run there; the steps port's reload is the refresh (T6195).
    'sessions.in-tab': { kind: 'unsupported', notice: 'Codex CLI loads no in-tab mod: no in-tab command, bands or toasts; a refresh is /exit, then codex resume' },
    'sessions.carry': { kind: 'unsupported', notice: 'Codex CLI has no in-tab refresh to carry crons, wakes, the plan or the scratchpad over; a resume keeps only the rollout' },
    'sessions.effort-writeback': NOT_BUILT,
    'tabs.title-status': NOT_BUILT,
    'tabs.waiting-state': NOT_BUILT,
    'tabs.memory': partial("the killed-step notice reads only Claude Code's reaper"),
    'wake.api-retry': NOT_BUILT,
    'wake.cost': NOT_BUILT,
    'skills.plugin': partial("teamrig's skills reach Codex only once `teamrig setup skills --host codex-cli --yes` copies them; no install step runs it"),
    'skills.team': NOT_BUILT,
    'skills.session-listing': NOT_BUILT,
    'helpers.start-rules': BUILT,
    'helpers.agent-types': NOT_BUILT,
    'move.host-files': NOT_BUILT,
    'plugin.hooks-file': provedOnWindows('plugin.hooks-file'),
    'plugin.hook-trust': NOT_BUILT,
    'plugin.install-update': NOT_BUILT,
    'plugin.cli-on-path': NOT_BUILT,
    'budget.transcripts': partial('a helper Codex starts is counted as a session of its own: no recorded helper rollout shows how it names its parent'),
    'budget.usage': BUILT,
    'budget.model-share': NOT_BUILT,
    'budget.week-reading': NOT_BUILT,
    'budget.five-hour': NOT_BUILT,
    'budget.status-line': NOT_BUILT,
    'budget.helper-weight': NOT_BUILT,
    'budget.pools': NOT_BUILT,
    'budget.windows': NOT_BUILT,
    'budget.tuning': NOT_BUILT,
    // Codex runs no hook when a turn fails: the kind is read from the rollout's turn end (T6923).
    'errors.kinds': partial('only a usage limit has its rule: the turn is sent on after the reset, by a wake check of another running tab'),
    'os.windows-sessions': BUILT,
    'os.windows-hooks': provedOnWindows('os.windows-hooks'),
    'os.linux': BUILT,
  },
};

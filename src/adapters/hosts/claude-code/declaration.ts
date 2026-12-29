import type { HostDeclaration, Support } from '../../../plugin-api/index.ts';
import { SESSION_VARIABLES } from './session-variables.ts';

/**
 * What teamrig does on Claude Code today: every feature but the two below. A row with no proof yet shows built, not
 * proven live on the parity page, and a row proved on some operating systems shows unproved on the rest, until a
 * live run there is recorded.
 */
const SUPPORTED: Support = { kind: 'supported', proofs: [] };

/**
 * The live Windows runs recorded in docs/proofs/claude-code.md: the scan of 2026-11-20, its re-run of 2026-11-23 and
 * one session's refresh and wakes of 2026-11-26.
 */
const SCAN: { readonly toolVersion: string; readonly date: string } = { toolVersion: '2.1.329', date: '2026-11-20' };
const RESCAN: { readonly toolVersion: string; readonly date: string } = { toolVersion: '2.1.330', date: '2026-11-23' };
const REFRESH_RUN: { readonly toolVersion: string; readonly date: string } = { toolVersion: '2.1.332', date: '2026-11-26' };

/**
 * A feature proved on Windows, its record under the feature id's heading in docs/proofs/claude-code.md (a heading's
 * anchor drops the id's dot).
 */
function provedOnWindows(feature: string, run: { readonly toolVersion: string; readonly date: string }): Support {
  return {
    kind: 'supported',
    proofs: [{ os: 'windows', toolVersion: run.toolVersion, date: run.date, evidence: `proofs/claude-code.md#${feature.replaceAll('.', '')}` }],
  };
}

/** Tuning a session's model and effort from the user's own results is designed and not built on any CLI yet. */
const TUNING: Support = { kind: 'unsupported', notice: "tuning from a user's own results is not built yet" };

/**
 * A failed turn's error is sorted by its Claude Code name into teamrig's classes (./turn-failure.ts), and each class
 * has its rule: a transient one is sent again with a back-off, an unnamed one and an answer over its length limit once,
 * a lasting one never (src/restore/api-error.ts); an expired login tells the person and is sent again after a login
 * (src/restore/login.ts), and a usage limit is sent again once the plan's window resets (src/restore/limit-resume.ts).
 * No class tells a context too long apart.
 */
const ERROR_KINDS: Support = {
  kind: 'partial',
  missing: 'a rule of its own for a context too long',
  notice:
    'overload, server, login and usage-limit errors are sent again, an unnamed error or an answer over its length limit once; ' +
    'a turn that failed another way waits for the person or the next wake',
  proofs: [],
};

export const declaration: HostDeclaration = {
  apiVersion: '3.0.0',
  id: 'claude-code',
  name: 'Claude Code',
  sessionVariables: SESSION_VARIABLES,
  // The instruction files Claude Code reads in any folder, its project folder at any depth (settings, hooks, skills,
  // rules, agent types and the CLAUDE.md inside it), and a plugin's manifest folder.
  repoGlobs: ['CLAUDE.md', 'CLAUDE.local.md', '**/.claude/**', '**/.claude-plugin/**'],
  // The line Claude Code ends a pull request with links here. A claude.ai artifact is a page a person publishes, so none is.
  ownLinks: ['https://claude.com/claude-code'],
  terms: ['Claude Code', 'CLAUDE.md', '.claude/', '/clear'],
  steps: ['host.rename', 'host.slim-setup', 'host.denial-sources'],
  manifest: {
    'rules.session-start': provedOnWindows('rules.session-start', RESCAN),
    'rules.instruction-files': provedOnWindows('rules.instruction-files', SCAN),
    'rules.rules-folder': SUPPORTED,
    'rules.memory': provedOnWindows('rules.memory', REFRESH_RUN),
    'rules.case-records': SUPPORTED,
    'rules.start-size': provedOnWindows('rules.start-size', REFRESH_RUN),
    'inbox.prompt-line': provedOnWindows('inbox.prompt-line', SCAN),
    'context.compact-hold': SUPPORTED,
    'context.size': provedOnWindows('context.size', SCAN),
    'context.refresh': provedOnWindows('context.refresh', RESCAN),
    'hooks.pretool-guard': provedOnWindows('hooks.pretool-guard', SCAN),
    'hooks.file-guard': provedOnWindows('hooks.file-guard', SCAN),
    'hooks.exec-review': SUPPORTED,
    'hooks.readonly-allow': provedOnWindows('hooks.readonly-allow', SCAN),
    'hooks.ask-refuse': SUPPORTED,
    'hooks.permission-refuse': SUPPORTED,
    'hooks.output-redact': SUPPORTED,
    'hooks.prompt-secret': SUPPORTED,
    'hooks.tool-failure': provedOnWindows('hooks.tool-failure', SCAN),
    'hooks.sandbox-writer': { kind: 'unsupported', notice: "the sandbox writer does not read Claude Code's /sandbox yet" },
    'permissions.deny-lines': SUPPORTED,
    'permissions.allow-sync': SUPPORTED,
    'permissions.auto-mode-routes': provedOnWindows('permissions.auto-mode-routes', SCAN),
    'sessions.open': provedOnWindows('sessions.open', SCAN),
    'sessions.resume': provedOnWindows('sessions.resume', SCAN),
    'sessions.identity': provedOnWindows('sessions.identity', SCAN),
    'sessions.wake': provedOnWindows('sessions.wake', SCAN),
    'sessions.turn-end': provedOnWindows('sessions.turn-end', SCAN),
    'sessions.process': SUPPORTED,
    'sessions.in-tab': SUPPORTED,
    'sessions.carry': SUPPORTED,
    'sessions.effort-writeback': SUPPORTED,
    'tabs.title-status': provedOnWindows('tabs.title-status', SCAN),
    'tabs.waiting-state': SUPPORTED,
    'tabs.memory': SUPPORTED,
    'wake.api-retry': SUPPORTED,
    'wake.cost': provedOnWindows('wake.cost', REFRESH_RUN),
    'skills.plugin': provedOnWindows('skills.plugin', RESCAN),
    'skills.team': provedOnWindows('skills.team', RESCAN),
    'skills.session-listing': provedOnWindows('skills.session-listing', RESCAN),
    'helpers.start-rules': SUPPORTED,
    'helpers.agent-types': SUPPORTED,
    'move.host-files': SUPPORTED,
    'plugin.hooks-file': provedOnWindows('plugin.hooks-file', SCAN),
    'plugin.hook-trust': SUPPORTED,
    'plugin.install-update': SUPPORTED,
    'plugin.cli-on-path': provedOnWindows('plugin.cli-on-path', RESCAN),
    'budget.transcripts': SUPPORTED,
    'budget.usage': SUPPORTED,
    'budget.model-share': SUPPORTED,
    'budget.week-reading': provedOnWindows('budget.week-reading', REFRESH_RUN),
    'budget.five-hour': SUPPORTED,
    'budget.status-line': provedOnWindows('budget.status-line', REFRESH_RUN),
    'budget.helper-weight': SUPPORTED,
    'budget.pools': SUPPORTED,
    'budget.windows': SUPPORTED,
    'budget.tuning': TUNING,
    'errors.kinds': ERROR_KINDS,
    'os.windows-sessions': provedOnWindows('os.windows-sessions', SCAN),
    'os.windows-hooks': provedOnWindows('os.windows-hooks', SCAN),
    'os.linux': SUPPORTED,
  },
};

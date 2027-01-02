function provedWin(heading, date) {
    return {
        kind: 'supported',
        proofs: [
            {
                os: 'windows',
                toolVersion: '1.5.14',
                date,
                evidence: `proofs/antigravity-cli.md#${heading}`,
            },
        ],
    };
}
const WIN_PERM_PROOF = {
    os: 'windows',
    toolVersion: '1.5.14',
    date: '2026-11-24',
    evidence: 'proofs/antigravity-cli.md#permissionsdeny-lines',
};
/** The home-folder lines' run: full paths deny in any case, with either separator and through a relative path. */
const WIN_HOME_DENY_PROOF = {
    os: 'windows',
    toolVersion: '1.5.22',
    date: '2026-12-12',
    evidence: 'proofs/antigravity-cli.md#permissionsdeny-lines',
};
const WIN_TRANSCRIPT_PROOF = {
    os: 'windows',
    toolVersion: '1.5.14',
    date: '2026-11-24',
    evidence: 'proofs/antigravity-cli.md#budgettranscripts',
};
const WIN_USAGE_PROOF = {
    os: 'windows',
    toolVersion: '1.5.14',
    date: '2026-11-24',
    evidence: 'proofs/antigravity-cli.md#budgetusage',
};
const UNPROVED = {
    kind: 'partial',
    missing: 'no live run yet',
    notice: 'built against Antigravity docs; no live agy run has proved it yet',
    proofs: [],
};
const NOT_YET = (what) => ({ kind: 'unsupported', notice: `${what} is not built yet` });
const NO_HOST_SUPPORT = (what) => ({ kind: 'unsupported', notice: `Antigravity has no ${what}` });
export const declaration = {
    apiVersion: '5.0.0',
    id: 'antigravity-cli',
    name: 'Antigravity CLI',
    steps: ['host.hooks-file', 'host.skills-folder'],
    sessionVariables: {
        marks: ['ANTIGRAVITY_CONVERSATION_ID'],
        identity: ['ANTIGRAVITY_CONVERSATION_ID'],
    },
    // Its own instruction file in any folder (AGENTS.md, which other hosts read too, is in the core's sensitive paths)
    // and its project folder at any depth (rules, skills, agent types).
    repoGlobs: ['GEMINI.md', '**/.agents/**'],
    manifest: {
        'rules.session-start': provedWin('rulessession-start', '2026-11-27'),
        'rules.instruction-files': provedWin('rulesinstruction-files', '2026-11-27'),
        'rules.rules-folder': {
            kind: 'partial',
            missing: 'project .agents/rules/ folder loading on agy 1.5.14',
            notice: 'agy 1.5.14 loads user ~/.gemini/config/rules/ into <user_rules>, but did not load .agents/rules/',
            proofs: [
                {
                    os: 'windows',
                    toolVersion: '1.5.14',
                    date: '2026-11-27',
                    evidence: 'proofs/antigravity-cli.md#rulesrules-folder',
                },
            ],
        },
        'rules.memory': NO_HOST_SUPPORT('per-project memory index'),
        'rules.case-records': {
            kind: 'partial',
            missing: "the handover's decisions and dead ends: they show at a fresh start, and Antigravity has no in-tab /clear mod (context.refresh)",
            notice: 'drafts on done, confirm and drop run in the CLI; the handover capture waits on a fresh start agy cannot make in a tab',
            proofs: [],
        },
        'rules.recall': {
            kind: 'partial',
            missing: 'memory notes: Antigravity keeps no per-project memory folder teamrig can read (rules.memory)',
            notice: 'recall answers from case records, skills and task notes, .agents/skills included; there are no memory notes to read',
            proofs: [],
        },
        'rules.start-size': UNPROVED,
        'inbox.prompt-line': provedWin('inboxprompt-line', '2026-11-27'),
        'context.compact-hold': NO_HOST_SUPPORT('PreCompact hook'),
        'context.size': {
            kind: 'partial',
            missing: 'live Stop hook threshold block proof',
            notice: 'sets thread: main on transcript_full.jsonl steps and reads contextReading; live threshold block not yet proved',
            proofs: [],
        },
        'context.refresh': NO_HOST_SUPPORT('in-tab /clear mod'),
        'hooks.pretool-guard': provedWin('hookspretool-guard', '2026-11-27'),
        'hooks.file-guard': provedWin('hooksfile-guard', '2026-11-27'),
        'hooks.exec-review': {
            kind: 'partial',
            missing: 'only the self-approve refusal is proved live',
            notice: 'exec-guard refuses self-approval on agy 1.5.14; the full teamrig exec approve route is not proved live yet',
            proofs: [
                {
                    os: 'windows',
                    toolVersion: '1.5.14',
                    date: '2026-11-27',
                    evidence: 'proofs/antigravity-cli.md#hooksexec-review',
                },
            ],
        },
        'hooks.readonly-allow': NO_HOST_SUPPORT('PreToolUse allow bypassing permission prompt'),
        'hooks.ask-refuse': UNPROVED,
        'hooks.permission-refuse': NO_HOST_SUPPORT('PermissionRequest hook'),
        'hooks.output-redact': {
            kind: 'partial',
            missing: 'any redaction on agy older than 1.5.22, and agy keeps the raw answer of an MCP tool in its own step file',
            notice: 'agy 1.5.22 replaces a built-in or MCP tool result through PostToolUse overwriteResult; agy still writes an MCP answer raw to brain/<id>/.system_generated/steps/<n>/output.txt, and agy 1.5.14 redacted nothing',
            proofs: [
                {
                    os: 'windows',
                    toolVersion: '1.5.22',
                    date: '2026-12-04',
                    evidence: 'proofs/antigravity-cli.md#hooksoutput-redact',
                },
                {
                    os: 'windows',
                    toolVersion: '1.5.22',
                    date: '2026-12-12',
                    evidence: 'proofs/antigravity-cli.md#hooksoutput-redact',
                },
            ],
        },
        'hooks.prompt-secret': {
            kind: 'partial',
            missing: 'PreInvocation cannot take back a prompt that was already typed',
            notice: 'blocks the turn before the model runs, but agy still saves the prompt to transcript files',
            proofs: [
                {
                    os: 'windows',
                    toolVersion: '1.5.14',
                    date: '2026-11-29',
                    evidence: 'proofs/antigravity-cli.md#hooksprompt-secret',
                },
            ],
        },
        'hooks.tool-failure': UNPROVED,
        'hooks.sandbox-writer': NO_HOST_SUPPORT('new tool input in its PreToolUse reply'),
        'permissions.deny-lines': {
            kind: 'partial',
            missing: 'pattern wildcards in read_file() and command(), subfolder globbing, and ~ expansion in read_file()',
            notice: 'agy 1.5.14 blocks root/full-path read_file(<file>) and exact command(<cmd>); bare command(*) matches in allow, but path/pattern wildcards (*, **), ~, and trailing-* rules do not fire on 1.5.14',
            proofs: [WIN_PERM_PROOF, WIN_HOME_DENY_PROOF],
        },
        'permissions.allow-sync': {
            kind: 'unsupported',
            notice: 'agy 1.5.14 does not match a trailing * in command(), so no rule approves a command prefix with any arguments',
        },
        'permissions.auto-mode-routes': NO_HOST_SUPPORT('Claude Code auto-mode routes'),
        // agy runs in a terminal; launchArgs passes --conversation, --model, --effort, --mode, --add-dir, and --prompt-interactive.
        'sessions.open': {
            kind: 'partial',
            missing: 'settingsFile mapping (launch settings file holds Claude Code keys), display-name flag, and granular sandbox restrictions (agy --sandbox is boolean)',
            notice: 'opens agy with --model, --effort, --mode (accept-edits, auto, plan), --add-dir, and --prompt-interactive; ignores settingsFile and display name, and has no granular sandbox flag',
            proofs: [
                {
                    os: 'windows',
                    toolVersion: '1.5.27',
                    date: '2026-12-19',
                    evidence: 'proofs/antigravity-cli.md#sessionsopen',
                },
            ],
        },
        'sessions.resume': {
            kind: 'partial',
            missing: 'Linux and macOS not yet proved live, and settingsFile is not passed',
            notice: 'resumes an agy conversation via --conversation <id>; proved live on Windows only, and ignores settingsFile',
            proofs: [
                {
                    os: 'windows',
                    toolVersion: '1.5.27',
                    date: '2026-12-19',
                    evidence: 'proofs/antigravity-cli.md#sessionsresume',
                },
            ],
        },
        'sessions.identity': {
            kind: 'partial',
            missing: 'projectDir, startedAs, sessionKind, and forcedEffort env vars',
            notice: 'reads sessionId from ANTIGRAVITY_CONVERSATION_ID; agy sets no start folder, start word, kind, or forced effort variable',
            proofs: [
                {
                    os: 'windows',
                    toolVersion: '1.5.27',
                    date: '2026-12-18',
                    evidence: 'proofs/antigravity-cli.md#sessionsidentity',
                },
            ],
        },
        'sessions.wake': NO_HOST_SUPPORT('in-tab wake mod'),
        'sessions.turn-end': UNPROVED,
        'sessions.process': {
            kind: 'partial',
            missing: 'CLI fork and background-job session detection',
            notice: 'identifies agy / agy.exe processes; agy has no CLI fork subcommand or background-job session command line',
            proofs: [
                {
                    os: 'windows',
                    toolVersion: '1.5.27',
                    date: '2026-12-18',
                    evidence: 'proofs/antigravity-cli.md#sessionsprocess',
                },
            ],
        },
        'sessions.in-tab': NO_HOST_SUPPORT('in-tab JS mod'),
        'sessions.carry': NO_HOST_SUPPORT('in-tab refresh carry'),
        'sessions.effort-writeback': NO_HOST_SUPPORT('effort level hook field'),
        'tabs.title-status': NO_HOST_SUPPORT('terminal tab title sequences'),
        'tabs.waiting-state': NO_HOST_SUPPORT('terminal tab waiting circles'),
        'tabs.memory': NO_HOST_SUPPORT('terminal tab memory tracking'),
        'wake.api-retry': NO_HOST_SUPPORT('StopFailure hook'),
        'wake.cost': NO_HOST_SUPPORT('in-tab wake cost tracking'),
        'skills.plugin': {
            kind: 'supported',
            proofs: [{ os: 'windows', toolVersion: '1.5.21', date: '2026-12-02', evidence: 'proofs/antigravity-cli.md#skillsplugin' }],
        },
        'skills.team': UNPROVED,
        'skills.session-listing': UNPROVED,
        'helpers.start-rules': UNPROVED,
        'helpers.agent-types': UNPROVED,
        'move.host-files': UNPROVED,
        'plugin.hooks-file': provedWin('pluginhooks-file', '2026-11-25'),
        'plugin.hook-trust': UNPROVED,
        'plugin.install-update': NO_HOST_SUPPORT('in-tab plugin reload mod'),
        'plugin.cli-on-path': UNPROVED,
        'budget.transcripts': {
            kind: 'partial',
            missing: 'helper/subagent thread split and per-project transcript filtering',
            notice: 'discovers and reads agy brain/<id>/.system_generated/logs/transcript_full.jsonl; helper threads are not split yet and transcripts carry no project folder',
            proofs: [WIN_TRANSCRIPT_PROOF],
        },
        'budget.usage': {
            kind: 'partial',
            missing: 'published Antigravity token weights',
            notice: 'meters input_tokens, cache_read_tokens, and output_tokens with estimated weights',
            proofs: [WIN_USAGE_PROOF],
        },
        'budget.model-share': {
            kind: 'partial',
            missing: 'live model-share reading proof',
            notice: 'PLANNER_RESPONSE carries model and token counts for antigravityUsageMeter; not yet proved live',
            proofs: [],
        },
        'budget.week-reading': NOT_YET('rate-limit window feed in status input'),
        'budget.five-hour': NOT_YET('rate-limit window feed in status input'),
        'budget.status-line': UNPROVED,
        'budget.helper-weight': NOT_YET('helper/subagent thread split'),
        'budget.pools': {
            kind: 'partial',
            missing: 'live pool reading proof',
            notice: 'PLANNER_RESPONSE carries token counts for antigravityUsageMeter; not yet proved live',
            proofs: [],
        },
        'budget.windows': NOT_YET('rate-limit window feed in status input'),
        'budget.tuning': NO_HOST_SUPPORT('model tuning'),
        'errors.kinds': NO_HOST_SUPPORT('StopFailure error kinds'),
        'os.windows-sessions': UNPROVED,
        'os.windows-hooks': provedWin('oswindows-hooks', '2026-11-27'),
        'os.linux': UNPROVED,
    },
};

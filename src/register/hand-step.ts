import { isRecord } from '../core/guards.ts';

// No node: import here: the fold and the views reach this file, and the read entry (src/read) runs without Node's
// built-ins. The CLI reads and hashes a hand step file (src/cli/hand-step-file.ts).

/** The hand step kinds read as shell: a PowerShell script, a bash script, a steps file whose code blocks are shell. */
export const SHELL_STEP_KINDS = ['.ps1', '.sh', '.md'] as const;

export type ShellStepKind = (typeof SHELL_STEP_KINDS)[number];

/**
 * The hand step kinds Node runs (T5149, issue #2201): teamrig needs Node, so every host has it, and Node 22.18 runs a
 * `.ts` or `.mts` file by stripping its types. The audit takes one only as a single file that loads nothing but
 * Node's built-ins (src/hooks/hand-step-modules.ts), so the pin covers every line that runs.
 */
export const NODE_STEP_KINDS = ['.mjs', '.mts', '.js', '.ts'] as const;

export type NodeStepKind = (typeof NODE_STEP_KINDS)[number];

/**
 * The file kinds a hand step for the human comes as (T2312, core rule 11), each with its own run line: the shell
 * kinds, a Python script (T5149) and the Node kinds. Any other kind is refused, so a team off Windows is served and
 * nothing runs through a program the line does not name.
 */
export const HAND_STEP_KINDS = [...SHELL_STEP_KINDS, '.py', ...NODE_STEP_KINDS] as const;

export type HandStepKind = (typeof HAND_STEP_KINDS)[number];

/** Whether `kind` is read as shell (its login calls scanned), so a `.py` or Node step is never read as bash. */
export function isShellStepKind(kind: HandStepKind): kind is ShellStepKind {
  return SHELL_STEP_KINDS.some((shell) => shell === kind);
}

/** Whether Node runs a step of `kind`, so the audit checks what the file loads. */
export function isNodeStepKind(kind: HandStepKind): kind is NodeStepKind {
  return NODE_STEP_KINDS.some((node) => node === kind);
}

/** The extension of the last name in `path`, after either separator, as node's extname gives it: '' for none or a dot file. */
function extensionOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot);
}

/** The kind of the hand step file at `path`, by its extension in any case; undefined for any other file. */
export function handStepKindOf(path: string): HandStepKind | undefined {
  const extension = extensionOf(path).toLowerCase();
  return HAND_STEP_KINDS.find((kind) => kind === extension);
}

/** Why the file at `path` is no hand step file, or undefined when it is one: only a kind with a run line is. */
export function handStepFileProblem(path: string): string | undefined {
  return handStepKindOf(path) === undefined ? `${path} is not a hand step file: only ${HAND_STEP_KINDS.join(', ')} files have a run line` : undefined;
}

/** `path` as one single-quoted PowerShell word: such a string takes a quote as two, and expands nothing. */
function powershellWord(path: string): string {
  return `'${path.replaceAll("'", "''")}'`;
}

/** `path` as one single-quoted bash word: such a string cannot hold a quote, so close it, put an escaped one, open it again. */
function bashWord(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`;
}

/**
 * Whether the absolute path an audit pinned is a Windows one (a drive or a UNC path), so its Python and Node run lines
 * are written for PowerShell, as the `.ps1` line is: cmd.exe would run a planted `py.exe` or `node.exe` from the
 * current folder before PATH, and PowerShell does not. The CLI resolved the path on the host the human runs it on.
 */
function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

/** The line Node runs a step by: in PowerShell on Windows, else through env, with the variables that preload code cleared. */
function nodeRunLine(path: string): string {
  return isWindowsPath(path) ? `$env:NODE_OPTIONS = $null; $env:NODE_PATH = $null; node ${powershellWord(path)}` : `env -u NODE_OPTIONS -u NODE_PATH node ${bashWord(path)}`;
}

/**
 * How the human runs a hand step file of each kind, quoted so a path with spaces or quotes runs as one. Python runs
 * isolated (`-I`: no script folder, user site or PYTHON* variables on its path, so a planted module beside the file
 * is not loaded), as `py -3` on Windows, where `python3` is often the store's stub. Node has no such flag, so its line
 * clears NODE_OPTIONS and NODE_PATH, which could load code before the step (T5149, tr-security's T6909 note N1).
 */
const RUN_LINES: Readonly<Record<HandStepKind, (path: string) => string>> = {
  '.ps1': (path) => `& ${powershellWord(path)}`,
  '.sh': (path) => `bash ${bashWord(path)}`,
  '.md': (path) => `follow the steps in ${path}`,
  '.py': (path) => (isWindowsPath(path) ? `py -3 -I ${powershellWord(path)}` : `python3 -I ${bashWord(path)}`),
  '.mjs': nodeRunLine,
  '.mts': nodeRunLine,
  '.js': nodeRunLine,
  '.ts': nodeRunLine,
};

/** The line the human runs the hand step file at `path` by, after its kind; undefined for a file of no hand step kind. */
export function runLineOf(path: string): string | undefined {
  const kind = handStepKindOf(path);
  return kind === undefined ? undefined : RUN_LINES[kind](path);
}

/** The PowerShell cmdlets that write, move or remove a file, an item or a setting: a hand step when a card holds one. */
const WRITE_CMDLETS = ['Set-Content', 'Add-Content', 'Clear-Content', 'Out-File', 'New-Item', 'Set-Item', 'Copy-Item', 'Move-Item', 'Rename-Item', 'Remove-Item', 'New-ItemProperty', 'Set-ItemProperty', 'Remove-ItemProperty'];

/**
 * The shapes a hand step takes when it is typed into text for the human instead of handed as an audited file (T2312,
 * core rule 11), each named in words: code (a backticked span, PowerShell's call operator, a write cmdlet, a JSON
 * object) or an ask to paste. The ask counts as much as the code: the card of the incident behind the rule held no
 * code, only "one paste adds the exact file ... to secretGuard.paths". `pasted` names a past paste, so it passes.
 */
const HAND_STEP_SHAPES: readonly (readonly [string, RegExp])[] = [
  ['a backticked span', /`[^`]+`/],
  ["PowerShell's call operator (& ')", /&\s*['"]/],
  ['a PowerShell write cmdlet', new RegExp(`\\b(?:${WRITE_CMDLETS.join('|')})\\b`, 'i')],
  ['a JSON object', /\{\s*"[^"]*"\s*:/],
  ['an ask to paste', /\bpast(?:e|es|ing)\b/i],
];

/** The hand step shape `text` holds, in words, the first that HAND_STEP_SHAPES lists; undefined when it holds none. */
export function handStepShapeOf(text: string): string | undefined {
  return HAND_STEP_SHAPES.find(([, shape]) => shape.test(text))?.[0];
}

/** What an audit pins: a hand step file by its absolute path, at the sha256 of its bytes (lowercase hex). */
export interface AuditPin {
  readonly path: string;
  readonly sha256: string;
}

/** An audit as its task keeps it: the pin, the session that audited the file, and when. */
export interface HandStepAudit extends AuditPin {
  readonly by: string;
  readonly at: string;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** How many characters of a pin's sha256 the lines about it show: enough to tell two audits of a file apart. */
const SHORT_SHA256 = 8;

/** A pin's sha256 as the lines about it show it, its first SHORT_SHA256 characters. */
export function shortSha256(sha256: string): string {
  return sha256.slice(0, SHORT_SHA256);
}

/** The pin an update line gives, or why it is not one. */
export function parseAuditPin(value: unknown): AuditPin | string {
  if (!isRecord(value)) {
    return 'audit is not an object';
  }
  const { path, sha256 } = value;
  if (typeof path !== 'string' || path.trim() === '' || /[\r\n]/.test(path) || typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) {
    return `bad audit ${JSON.stringify(value)}`;
  }
  return { path, sha256 };
}

/** The audit a task keeps of the file at `path`, the latest one; undefined when none pins it. */
export function auditOf(audits: readonly HandStepAudit[], path: string): HandStepAudit | undefined {
  return audits.find((audit) => audit.path === path);
}

/** A task's audits after `audit`: one per path, the latest audit of a path replacing the one before, in the order first audited. */
export function withAudit(audits: readonly HandStepAudit[], audit: HandStepAudit): readonly HandStepAudit[] {
  return audits.some((kept) => kept.path === audit.path) ? audits.map((kept) => (kept.path === audit.path ? audit : kept)) : [...audits, audit];
}

/**
 * The sha256 each card's hand step file has now, by its path, as the CLI read it just before the card prints
 * (T2312): null for a file gone. `set --run` matched the file only when the card was written, so every print matches
 * it again; a path the map lacks reads as one gone, so a caller that read no file never hands the owner a run line.
 */
export type RunFiles = ReadonlyMap<string, string | null>;

/**
 * How the hand step file an audit pins drifted from it (`CHANGED since its audit (sha256 <8> by <who>, now <8>)` or
 * `MISSING since its audit (...)`), by the sha256 it has now in `runFiles`; undefined while it still has the pinned one.
 */
export function runFileDrift(audit: HandStepAudit, runFiles: RunFiles): string | undefined {
  const now = runFiles.get(audit.path);
  if (now === audit.sha256) {
    return undefined;
  }
  const pinned = `sha256 ${shortSha256(audit.sha256)} by ${audit.by}`;
  return typeof now === 'string' ? `CHANGED since its audit (${pinned}, now ${shortSha256(now)})` : `MISSING since its audit (${pinned})`;
}

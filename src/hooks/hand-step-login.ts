import { runsOf } from '../package-guard/programs.ts';
import { subcommandOf } from '../package-guard/runners.ts';
import { GIT_VALUED_OPTIONS } from '../push-guard/invocations.ts';
import type { ShellDialect, ShellWord } from '../push-guard/tokenizer.ts';
import type { ShellStepKind } from '../register/hand-step.ts';
import { mayBeGhCall } from './gh-writes.ts';

/**
 * The hand step files that would act on the human's own login (T4896, core rule 11): a hand step runs in the human's
 * shell, where `gh` and git over https use whatever key that machine's keyring holds, which may be another project's
 * and skips teamrig's check of who may. So `audit --file` refuses a file that calls `gh`, or a git command that
 * reaches a remote, naming each call; a repository setting goes as a click path, a host call or a push as a teamrig
 * command the session runs after. A git call that blanks every credential helper and refuses ssh on its own command
 * line passes (T7375): the only login it can use is one the human types at git's prompt. It reads the file's own words as the exec guard reads a line (`runsOf`): a script
 * the file starts by path is not read, so it is a check against mistakes, as the reviewer's read is the audit.
 */

/** One call a hand step file makes on the human's login, as its words read. */
export interface LoginCall {
  readonly program: 'gh' | 'git';
  /** The call's words, joined by spaces as the file writes them: `gh pr merge 12`. */
  readonly words: string;
}

/** The git commands that always reach a remote. */
const NETWORK_GIT: ReadonlySet<string> = new Set(['push', 'fetch', 'pull', 'clone', 'ls-remote']);

/** The git commands that reach a remote only through one of their subcommands: `git remote update`, `git submodule update`. */
const NETWORK_GIT_SUBCOMMANDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['remote', new Set(['update', 'prune', 'show'])],
  ['submodule', new Set(['update'])],
]);

/** The fence info words of each shell; any other fence, or none, is read as both bash and PowerShell. */
const FENCE_DIALECTS: ReadonlyMap<string, ShellDialect> = new Map([
  ...['bash', 'sh', 'shell', 'zsh', 'console'].map((word): [string, ShellDialect] => [word, 'bash']),
  ...['powershell', 'pwsh', 'ps1', 'ps'].map((word): [string, ShellDialect] => [word, 'powershell']),
  ...['cmd', 'bat', 'batch'].map((word): [string, ShellDialect] => [word, 'cmd']),
]);

/** A fenced block of a Markdown file: its fence, its info string and its body, up to a closing fence of the same kind. */
const FENCE = /^ {0,3}(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^ {0,3}\1/gmu;

/** An inline code span of a Markdown line: `gh pr view 7`. */
const CODE_SPAN = /`([^`\n]+)`/gu;

/** An inline code span of one plain name and nothing a shell expands or splits on: `gh`, `restic.exe`. */
const PLAIN_NAME_SPAN = /^\s*[\w.+-]+\s*$/u;

/** A prompt a console block writes before a command: `$ `, `> `, `PS C:\x> `. */
const PROMPT = /^[ \t]*(?:\$|>|PS[^>\n]*>)[ \t]+/gmu;

/** The text of each word, joined by spaces. */
function wordsText(words: readonly ShellWord[]): string {
  return words.map((word) => word.text).join(' ');
}

/** True when a git run's words reach a remote: a network command, or one reaching it through its subcommand. */
function reachesRemote(args: readonly ShellWord[]): boolean {
  const { name, rest } = subcommandOf(args, GIT_VALUED_OPTIONS);
  if (name === undefined) {
    return false;
  }
  if (NETWORK_GIT.has(name)) {
    return true;
  }
  const [sub] = rest;
  return sub !== undefined && !sub.dynamic && (NETWORK_GIT_SUBCOMMANDS.get(name)?.has(sub.text) ?? false);
}

/** A git config key's three parts: section and variable compare in any case, the subsection (`ssh`, a URL) as written. */
interface ConfigKey {
  readonly section: string;
  readonly subsection: string | undefined;
  readonly variable: string;
}

/** Splits `credential.https://example.com.helper` as git does: the section up to the first dot, the variable after the last. */
function configKey(text: string): ConfigKey {
  const first = text.indexOf('.');
  const last = text.lastIndexOf('.');
  return {
    section: (first < 0 ? text : text.slice(0, first)).toLowerCase(),
    subsection: first < last ? text.slice(first + 1, last) : undefined,
    variable: (last < 0 ? '' : text.slice(last + 1)).toLowerCase(),
  };
}

/** Config sections whose setting may read another file, which can name a helper after the blank. */
const INCLUDE_SECTIONS: ReadonlySet<string> = new Set(['include', 'includeif']);

/**
 * True when a git call's own global options leave it no login of the human's but what the human types at git's
 * prompt (T7375, the route a token typed there takes): `-c credential.helper=` clears every credential helper git read
 * before it, generic and URL-scoped alike (git's credential.c reads them all in order and an empty value empties the
 * list; the command line is read last, and the git commands it starts read the same `-c`), with no later `-c` adding
 * one back or including a file, and `-c protocol.ssh.allow=never`, as an ssh remote, or an `insteadOf` rewriting the
 * remote to one, takes the human's SSH key, which no helper governs. A word known only when it runs, or a
 * `--config-env` naming one of those settings, may undo either, so it counts as not blanked. It reads the git words,
 * not the human's files: a reviewer still reads for a `.netrc` or an `http.extraHeader` git would also send.
 */
function blanksHumanLogin(args: readonly ShellWord[]): boolean {
  let blanked = false;
  let sshNever = false;
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index];
    if (word === undefined || word.dynamic) {
      return false;
    }
    if (!word.text.startsWith('-') || word.text === '--') {
      break;
    }
    const equals = word.text.startsWith('--') ? word.text.indexOf('=') : -1;
    const name = equals < 0 ? word.text : word.text.slice(0, equals);
    if (!GIT_VALUED_OPTIONS.has(name)) {
      continue;
    }
    const value = equals < 0 ? args[(index += 1)] : { text: word.text.slice(equals + 1), dynamic: false };
    if (value === undefined || value.dynamic) {
      return false;
    }
    if (name !== '-c' && name !== '--config-env') {
      continue;
    }
    const assign = value.text.indexOf('=');
    const key = configKey(assign < 0 ? value.text : value.text.slice(0, assign));
    const setting = name === '-c' && assign >= 0 ? value.text.slice(assign + 1) : undefined;
    if (INCLUDE_SECTIONS.has(key.section)) {
      return false;
    }
    if (key.section === 'credential' && key.variable === 'helper') {
      // A URL-scoped blank empties the list only for its URL: it adds no helper, so it neither blanks nor undoes one.
      if (setting !== '' || key.subsection === undefined) {
        blanked = setting === '' && key.subsection === undefined;
      }
    } else if (key.section === 'protocol' && key.subsection === 'ssh' && key.variable === 'allow') {
      sshNever = setting?.toLowerCase() === 'never';
    }
  }
  return blanked && sshNever;
}

/** A file name written out in full, with no part known only when the shell runs it: `restic.exe`, `gh`. */
const LITERAL_FILE_NAME = /^[\w.+-]+$/u;

/** gh's own file names and the Windows shims that start it, in lowercase. */
const GH_FILE_NAMES: ReadonlySet<string> = new Set(['gh', 'gh.exe', 'gh.cmd', 'gh.bat', 'gh.ps1']);

/** Windows drops the dots and blanks that end a path's last part, so `gh.exe.` opens `gh.exe`. */
const TRAILING_DOTS = /[. ]+$/u;

/** A word of a script naming one of gh's file names: `command -v gh`, `"$D/gh.exe"`, not a longer word such as `ghost`. */
const NAMES_GH = /(?<![\w-])gh(?:\.(?:exe|cmd|bat|ps1))?(?![\w-])/iu;

/**
 * True when a program word known only when it runs ends in a file name written out in full that is not gh's: the
 * tail after its last `/` or `\` (`$Dir\restic.exe`), less the dots and blanks Windows drops. A tail with a
 * variable in it (`$D/$TOOL`), or a word with no folder before it (`$GH`), may still be gh.
 */
function namesOtherFile(program: string): boolean {
  const slash = Math.max(program.lastIndexOf('/'), program.lastIndexOf('\\'));
  if (slash < 0) {
    return false;
  }
  const tail = program.slice(slash + 1).replace(TRAILING_DOTS, '');
  return LITERAL_FILE_NAME.test(tail) && !GH_FILE_NAMES.has(tail.toLowerCase());
}

/** The login calls one script makes, read in one dialect, in the order it makes them. */
function scriptCalls(script: string, dialect: ShellDialect, home: string): LoginCall[] {
  const runs = runsOf(script, { cwd: undefined, home, dialect });
  const calls: LoginCall[] = [];
  for (const run of runs.programs) {
    if (run.name === 'gh') {
      calls.push({ program: 'gh', words: wordsText([run.program, ...run.args]) });
    } else if (run.name === 'git' && reachesRemote(run.args) && !blanksHumanLogin(run.args)) {
      calls.push({ program: 'git', words: wordsText([run.program, ...run.args]) });
    }
  }
  // A program only known when it runs (`$GH pr merge 7`) whose words read as gh's, unless its file name is written
  // out and is not gh's (`& "$Dir\restic.exe" version`) in a script that names gh nowhere: one that does may have
  // copied or linked gh to that name first.
  const mayRenameGh = NAMES_GH.test(script);
  for (const run of runs.opaque) {
    if (mayBeGhCall(run.args) && (mayRenameGh || !namesOtherFile(run.program.text))) {
      calls.push({ program: 'gh', words: wordsText([run.program, ...run.args]) });
    }
  }
  return calls;
}

/** One script a hand step file holds, with the dialects it is read in. */
export interface StepScript {
  readonly script: string;
  readonly dialects: readonly ShellDialect[];
}

/** The scripts a Markdown file holds, each with the dialects it is read in: its fenced blocks, then its inline code spans other than one plain name. */
function markdownScripts(text: string): StepScript[] {
  const scripts: StepScript[] = [];
  const BOTH: readonly ShellDialect[] = ['bash', 'powershell'];
  for (const [, , info, body] of text.matchAll(FENCE)) {
    const word = (info ?? '').trim().split(/\s+/u)[0]?.toLowerCase() ?? '';
    const dialect = FENCE_DIALECTS.get(word);
    scripts.push({ script: (body ?? '').replace(PROMPT, ''), dialects: dialect === undefined ? BOTH : [dialect] });
  }
  const prose = text.replace(FENCE, '');
  for (const [, span] of prose.matchAll(CODE_SPAN)) {
    // A span of one plain name in a sentence names a tool (`No step calls \`gh\` here`); any other span is read, as
    // a word with braces or an operator (`{gh,pr,merge,7}`, `gh;gh`) still runs a command.
    if (!PLAIN_NAME_SPAN.test(span ?? '')) {
      scripts.push({ script: span ?? '', dialects: BOTH });
    }
  }
  return scripts;
}

/**
 * The scripts the hand step file of `kind` with `text` holds, in file order: a `.ps1` read whole as PowerShell, a
 * `.sh` as bash, a `.md`'s fenced blocks by their info string and its inline code spans other than one plain name.
 */
export function stepScriptsOf(text: string, kind: ShellStepKind): StepScript[] {
  return kind === '.md' ? markdownScripts(text) : [{ script: text, dialects: [kind === '.ps1' ? 'powershell' : 'bash'] }];
}

/** Each call the hand step file of `kind` with `text` makes on the human's login, once each, in file order (stepScriptsOf). */
export function loginCallsOf(text: string, kind: ShellStepKind, home: string): LoginCall[] {
  const seen = new Set<string>();
  const calls: LoginCall[] = [];
  for (const { script, dialects } of stepScriptsOf(text, kind)) {
    for (const dialect of dialects) {
      for (const call of scriptCalls(script, dialect, home)) {
        if (!seen.has(call.words)) {
          seen.add(call.words);
          calls.push(call);
        }
      }
    }
  }
  return calls;
}

/**
 * Why `audit --file` refuses the hand step file at `path`, naming each login call it makes and the route instead;
 * undefined when it makes none.
 */
export function loginCallProblem(path: string, calls: readonly LoginCall[]): string | undefined {
  if (calls.length === 0) {
    return undefined;
  }
  const named = calls.map((call) => call.words).join('; ');
  return (
    `${path} runs on the human's own login: ${named}. A hand step never calls the code host's CLI or a git command that ` +
    "reaches a remote, which take whatever key the human's keyring holds (core rule 11): hand a repository setting as " +
    'a click path in a .md file, and run a host call or a push yourself after, through teamrig, which uses the key the team saved; ' +
    'a push only the human may make blanks every helper and ssh on its own line (git -c credential.helper= -c protocol.ssh.allow=never push ...), ' +
    "so git asks for a token at its prompt"
  );
}

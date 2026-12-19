import { posix, win32 } from 'node:path';
import type { LineRuns } from '../package-guard/programs.ts';
import { Location } from '../push-guard/location.ts';
import { isStaticWord, parseShell, type Redirection, type ShellDialect, type ShellWord } from '../push-guard/tokenizer.ts';
import { aliasFormOf, nativePathOf, samePathKey } from './path-spelling.ts';
import { recordWordsOfLine } from './record-prose.ts';

/**
 * Whether a shell line names a team config (#2199), for the config guard: a shell line's writes cannot be told from
 * its reads, so a line that names one is refused whatever it does. A line naming `teams/<team>/config.json`, or
 * `config.json` with the kit home on it, always counts, and so does any `config.json` on a line run inside a team's
 * folder or the `teams` folder itself, where `tar -C .. -xf a config.json` reaches the config with no word naming it.
 * In the kit home outside them a `config.json` counts only where it may land on a team config: a line the guard cannot
 * read word by word (it does not parse whole, moves its folder, runs a program in another folder such as `env -C dir`,
 * has a word only known when it runs, or starts a script file or a shell fed by a pipe), a line naming a `teams`
 * folder, a name or pattern a folder walker matches at any depth (`find -name config.json`, `--include=config.json`, a
 * glob), a spelling whose folder the line does not fix (`~/`, a drive's own folder `D:config.json`, a device or share
 * path), or a path that resolves, written or through a link, to a team config. So another folder's `config.json`, a URL
 * and search or body text pass. A line of only teamrig record commands is judged without its prose (`recordWordsOfLine`):
 * a path in a note is text the register stores.
 * It reads only the line: inline code that builds `teams` out of pieces, or a link in the kit home used as a `-C`
 * folder, still reaches the file, like a script the session writes (stopgap T791).
 */

/**
 * A team config path in a line: `teams/<team>/config.json`, any slash, a glob or variable as the team too, its 8.3
 * short name (`CONFIG~1.JSO`) and the trailing dots Windows drops (`config.json.`) included.
 */
const TEAM_CONFIG_TAIL = /teams[\\/]+[^\s\\/'"]+[\\/]+config(?:\.json|~\d+\.jso)(?![\w-]|\.+[\w-])/i;

/** `config.json` as a file name of its own (its short name too): not `tsconfig.json`, `config.json5` or `config.json.bak`. */
const CONFIG_FILE_WORD = /(?<![\w.-])config(?:\.json|~\d+\.jso)(?![\w-]|\.+[\w-])/i;

/** Every {@link CONFIG_FILE_WORD} in a text. */
const CONFIG_FILE_WORDS = new RegExp(CONFIG_FILE_WORD.source, 'gi');

/** A line reaching into the kit home: its folder, or the variable that moves it. */
const KIT_HOME_WORD = /(?<![\w-])\.teamrig(?![\w-])|TEAMRIG_HOME/i;

/** A `teams` folder named anywhere: in a path, or as a piece code joins into one (`path.join('teams', ...)`). */
const TEAMS_WORD = /(?<![\w-])teams(?![\w-])/i;

/**
 * A team config by its tail, `teams/<team>/config.json`, on a path in its compare form (one slash kind). Its 8.3 short
 * name (`CONFIG~1.JSO`) counts too: Windows opens the config by it, and the real path gives it back unchanged.
 */
export const TEAM_CONFIG_FILE = /(?:^|\/)teams\/+[^/]+\/+config(?:\.json|~\d+\.jso)$/i;

/** A `teams` folder or one inside it, on a path below the kit home in its compare form. */
const TEAMS_FOLDER = /(?:^|\/)teams(?:\/|$)/i;

/** A character that ends a path spelling on its left: a blank, a quote, a shell operator, or an option's `=` or `,`. */
const SPELLING_STOP = /[\s'"`;&|<>()=,]/;

/** A URL, whose last segment a download writes in the folder it runs in (`curl -O`, `wget`). */
const URL_HEAD = /^[a-z][\w+.-]*:\/\//i;

/** Characters a program that matches names itself reads as a pattern (`find -path`, `git` pathspecs, `rsync`). */
const PATTERN = /[*?[\]{}]/;

/** A Windows drive's own folder (`D:config.json`), which differs from the line's. */
const DRIVE_RELATIVE = /^[a-z]:(?![\\/])/i;

/** A Windows drive head, whose colon is no option's or data stream's. */
const DRIVE_HEAD = /^[a-z]:[\\/]/i;

/** What comes before a spelling standing alone as an argument's value: nothing, an option's `=` or `:`, or a list's `,`. */
const VALUE_START = /^[=:,]?$/;

/** The line as the config guard reads it. */
export interface TeamConfigLine {
  /** The line as written. */
  readonly command: string;
  /** Each text its shell may run. */
  readonly readings: readonly string[];
  /** The shell that reads it. */
  readonly dialect: ShellDialect;
  /** What every reading runs. */
  readonly runs: LineRuns;
  /** The folder it runs in. */
  readonly cwd: string;
}

export interface TeamConfigLineEnv {
  /** The folder the hook runs in, against which a relative cwd resolves. */
  readonly cwd: string;
  readonly home: string;
  readonly platform: NodeJS.Platform;
  /** The session's team config; its kit home holds every team's. */
  readonly configPath: string;
  /** The real path of an existing path (links and case resolved), or undefined when nothing is there. */
  readonly canonical: (path: string) => Promise<string | undefined>;
}

/** A path a line writes that ends in a config file name. */
interface Spelling {
  /** Its path, past an option's or a data stream's colon. */
  readonly text: string;
  /** All of it as the text writes it, a device path's `\\?\` head included. */
  readonly written: string;
  /** True when it is an argument's whole value, as a name a folder walker matches at any depth. */
  readonly alone: boolean;
}

/** The kit home a team config sits in: `<home>/teams/<team>/config.json`. */
export function kitHomeOf(configPath: string, platform: NodeJS.Platform): string {
  const path = platform === 'win32' ? win32 : posix;
  return path.dirname(path.dirname(path.dirname(configPath)));
}

/** The spelling's path: past an option's or a data stream's colon (`-Path:x/config.json`), but not a drive's. */
function pathPartOf(spelling: string): string {
  if (URL_HEAD.test(spelling)) {
    return spelling;
  }
  const colon = spelling.lastIndexOf(':');
  return colon === -1 || (colon === 1 && DRIVE_HEAD.test(spelling)) ? spelling : spelling.slice(colon + 1);
}

/** Each path in a text that ends in a config file name; `asWord` when the text is one word's value. */
function spellingsIn(text: string, asWord: boolean): Spelling[] {
  return [...text.matchAll(CONFIG_FILE_WORDS)].map((match) => {
    const end = match.index + match[0].length;
    let start = match.index;
    while (start > 0 && !SPELLING_STOP.test(text.charAt(start - 1))) {
      start -= 1;
    }
    const written = text.slice(start, end);
    const path = pathPartOf(written);
    const before = text.slice(0, end - path.length);
    return { text: path, written, alone: asWord && end === text.length && VALUE_START.test(before.slice(-1)) };
  });
}

/** True when the word's text is its value: bash's quotes and expansions read, any other shell's only known part. */
function isPlain(word: ShellWord, dialect: ShellDialect): boolean {
  return dialect === 'bash' ? isStaticWord(word) : !word.dynamic;
}

/** The words a command writes: its own, what it reads on stdin, and the files it redirects. */
function wordsOf(words: readonly ShellWord[], stdin: ShellWord | undefined, redirections: readonly Redirection[]): ShellWord[] {
  const targets = redirections.flatMap((redirection) => (redirection.target === undefined ? [] : [redirection.target]));
  return [...words, ...(stdin === undefined ? [] : [stdin]), ...targets];
}

/**
 * Every word the line writes, its own commands' (a launcher's too, such as `find -name x -exec`) and those of the
 * scripts it starts, or undefined when the guard cannot read it word by word: it does not parse with confidence,
 * moves its folder, starts a program only known when it runs, a script file or a shell it cannot read, runs a program
 * in another folder (`env -C dir`), or has a word only known when it runs.
 */
function plainWordsOf(line: TeamConfigLine, env: TeamConfigLineEnv): ShellWord[] | undefined {
  const { runs } = line;
  const parse = parseShell(line.command, line.dialect);
  if (!parse.complete || parse.skipped) {
    return undefined;
  }
  if (runs.moves.length > 0 || runs.opaque.length > 0 || runs.fedShells.length > 0 || runs.foreignShells.length > 0 || runs.files.length > 0) {
    return undefined;
  }
  const start = new Location(line.cwd, env.home).dir;
  if (runs.programs.some((run) => run.dir === undefined || run.dir !== start)) {
    return undefined;
  }
  const written: (readonly [readonly ShellWord[], ShellDialect])[] = [
    ...parse.commands.map((command) => [wordsOf(command.words, command.stdin, command.redirections), line.dialect] as const),
    ...runs.programs.map((run) => [wordsOf([run.program, ...run.args], run.stdin, run.redirections), run.dialect] as const),
    ...runs.bare.map((bare) => [wordsOf(bare.words, undefined, bare.redirections), bare.dialect] as const),
  ];
  return written.every(([words, dialect]) => words.every((word) => isPlain(word, dialect))) ? written.flatMap(([words]) => words) : undefined;
}

/** True when a spelling may name a team config from the folder the line runs in. */
async function reachesTeamConfig(spelling: Spelling, cwd: string, env: TeamConfigLineEnv): Promise<boolean> {
  const { text } = spelling;
  const folderless = !/[\\/]/.test(text);
  if (PATTERN.test(text) || text.startsWith('~') || (spelling.alone && folderless)) {
    return true;
  }
  if (env.platform === 'win32' && (DRIVE_RELATIVE.test(text) || aliasFormOf(spelling.written) !== undefined)) {
    return true;
  }
  const native = nativePathOf(URL_HEAD.test(text) ? (text.split(/[\\/]/).pop() ?? text) : text, env.platform);
  const absolute = (env.platform === 'win32' ? win32 : posix).resolve(cwd, native);
  if (TEAM_CONFIG_FILE.test(samePathKey(absolute, cwd, env.platform))) {
    return true;
  }
  const real = await env.canonical(absolute);
  return real !== undefined && TEAM_CONFIG_FILE.test(samePathKey(real, cwd, env.platform));
}

/** True when the shell line names a team config, by its path or by a `config.json` that may land on one. */
export async function namesTeamConfig(line: TeamConfigLine, env: TeamConfigLineEnv): Promise<boolean> {
  const readings = line.readings.length === 0 ? [line.command] : line.readings;
  const record = recordWordsOfLine(readings, { cwd: line.cwd, home: env.home, dialect: line.dialect });
  const texts = record === undefined ? [line.command, ...line.readings] : record.map((word) => word.text);
  if (texts.some((text) => TEAM_CONFIG_TAIL.test(text))) {
    return true;
  }
  if (!texts.some((text) => CONFIG_FILE_WORD.test(text))) {
    return false;
  }
  if (texts.some((text) => KIT_HOME_WORD.test(text))) {
    return true;
  }
  const home = samePathKey(kitHomeOf(env.configPath, env.platform), env.cwd, env.platform);
  const here = samePathKey(line.cwd, env.cwd, env.platform);
  if (here !== home && !here.startsWith(`${home}/`)) {
    return false;
  }
  if (TEAMS_FOLDER.test(here.slice(home.length))) {
    return true;
  }
  const words = record ?? plainWordsOf(line, env);
  if (words === undefined || [...texts, ...words.map((word) => word.text)].some((text) => TEAMS_WORD.test(text))) {
    return true;
  }
  const spellings = [...texts.flatMap((text) => spellingsIn(text, false)), ...words.flatMap((word) => spellingsIn(word.text, true))];
  for (const spelling of spellings) {
    if (await reachesTeamConfig(spelling, line.cwd, env)) {
      return true;
    }
  }
  return false;
}

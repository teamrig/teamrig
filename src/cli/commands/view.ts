import { guardedPlaceOf, type GuardedReadEnv } from '../../hooks/guarded-read.ts';
import { pathsOf } from '../../hooks/place-keys.ts';
import { secretGuardOf, secretReason } from '../../hooks/secret-guard.ts';
import { secretRulesOf } from '../../secret-guard/rules.ts';
import { onePositional, UsageError, type ParsedArgs } from '../args.ts';
import { namedCallerOf } from '../inputs.ts';
import { writeRedacted } from '../redacted-output.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { secretFilesOf } from '../secret-files.ts';
import { guardLoadOf, type GuardLoad } from './hook-guard-load.ts';
import { installPlacesOf } from './hook-install-guard.ts';

/** The most of a file `view` reads, from its start: a longer one is read that far and says so. */
export const VIEW_READ_BYTES = 8 * 1024 * 1024;

/** The most lines one `view` prints, so a long file costs its reader no more than a page of it at a time. */
export const VIEW_MAX_LINES = 2000;

/** The most text one `view` prints, for a file of a few very long lines. */
export const VIEW_MAX_BYTES = 256 * 1024;

/** A file's lines `--lines` asks for, counted from 1, both ends kept. */
interface LineRange {
  readonly first: number;
  readonly last: number;
}

function rangeOf(text: string | undefined): LineRange | undefined {
  if (text === undefined) {
    return undefined;
  }
  const match = /^(\d+)-(\d+)$/.exec(text);
  const [first, last] = [Number(match?.[1]), Number(match?.[2])];
  if (match === null || first < 1 || last < first) {
    throw new UsageError('--lines takes <first>-<last>, counted from 1, such as 1-200');
  }
  return { first, last };
}

function patternOf(text: string | undefined): RegExp | undefined {
  if (text === undefined) {
    return undefined;
  }
  try {
    return new RegExp(text, 'i');
  } catch {
    throw new UsageError(`--grep takes a regular expression, and ${text} is not one`);
  }
}

/** A numbered line of the file, as `<number>\t<text>`. */
interface NumberedLine {
  readonly number: number;
  readonly text: string;
}

/** The file's lines `--lines` and `--grep` keep, numbered. */
function keptLines(text: string, range: LineRange | undefined, pattern: RegExp | undefined): NumberedLine[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') {
    lines.pop();
  }
  return lines
    .map((line, index) => ({ number: index + 1, text: line }))
    .filter(({ number }) => range === undefined || (number >= range.first && number <= range.last))
    .filter(({ text: line }) => pattern === undefined || pattern.test(line));
}

/** The kept lines up to the caps, then a line naming where the cut fell and how to read on. */
function printedLines(lines: readonly NumberedLine[]): string[] {
  const printed: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const shown = `${line.number}\t${line.text}`;
    bytes += Buffer.byteLength(shown, 'utf8') + 1;
    if (printed.length === VIEW_MAX_LINES || bytes > VIEW_MAX_BYTES) {
      return [...printed, `[cut at line ${line.number}: read on with --lines ${line.number}-${line.number + VIEW_MAX_LINES - 1}]`];
    }
    printed.push(shown);
  }
  return printed;
}

function readEnvOf(runtime: CliRuntime, guard: GuardLoad | undefined, places: GuardedReadEnv['places']): GuardedReadEnv {
  return {
    cwd: runtime.cwd,
    platform: runtime.platform,
    canonical: (path) => runtime.files.realPath(path),
    places,
    configPath: guard?.configPath,
  };
}

/**
 * The first of `paths` that is a secret file by the secret guard's globs (its defaults, every host's and the team's
 * `secretGuard.paths`), or undefined when none is or the team lets secret reads through (`secretReads: allow`). The
 * shell line's check reads the path as written, while `view` reads where it leads: a link whose name is no secret file
 * still reaches here, so both the path as given and its real path are judged, as a host read of either would be.
 */
function secretFileAmong(paths: readonly string[], runtime: CliRuntime, guard: GuardLoad | undefined): string | undefined {
  const config = secretGuardOf(guard?.load);
  if (config.secretReads === 'allow') {
    return undefined;
  }
  const rules = secretRulesOf(config, runtime.userHome, runtime.platform, secretFilesOf(runtime));
  return paths.find((path) => rules.paths.listed(path));
}

/** The file's text and whether it was longer than `view` reads, or undefined when no regular file is there. */
async function fileTextOf(runtime: CliRuntime, real: string): Promise<{ readonly text: string; readonly longer: boolean } | undefined> {
  const text = await runtime.files.readHead(real, VIEW_READ_BYTES);
  if (text === undefined) {
    return undefined;
  }
  return { text, longer: ((await runtime.files.size(real)) ?? 0) > VIEW_READ_BYTES };
}

/**
 * `teamrig view <path> [--lines <first>-<last>] [--grep <pattern>]` (T7703): prints a file, or a folder's entry names,
 * in a place teamrig's guards keep a session's shell line from naming at all (the install, a team's config, exec log and
 * owner proofs, its terminal host copies, the pass records), as numbered lines, at most a page at a time, with secrets masked.
 * The path is judged by where it really leads, so a link out of a place is refused like any path outside them; a
 * path in none of them is refused, as every AI CLI's own file tool reads it. A secret file, by its name as given or
 * where it leads, is refused as the secret guard refuses a host read of it, before any of it is read.
 */
export async function view(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const path = onePositional(args, 'path');
  const range = rangeOf(args.flags.get('lines'));
  const pattern = patternOf(args.flags.get('grep'));
  const absolute = pathsOf(runtime.platform).resolve(runtime.cwd, path);
  const real = await runtime.files.realPath(absolute);
  if (real === undefined) {
    throw new RefusedError(`nothing is at ${absolute}`);
  }
  const guard = await guardLoadOf(runtime.cwd, runtime);
  const secret = secretFileAmong([absolute, real], runtime, guard);
  if (secret !== undefined) {
    throw new RefusedError(secretReason([{ kind: 'file', path: secret }]));
  }
  const place = await guardedPlaceOf(real, readEnvOf(runtime, guard, await installPlacesOf(runtime, guard)));
  if (place === undefined) {
    throw new RefusedError(
      `teamrig view reads only the places teamrig's guards keep a shell line from naming (the install, a team's config, ` +
        `exec log and owner proofs, its terminal host copies, the pass records), and ${real} is in none of them: read it with your ` +
        "AI CLI's own file tool.",
    );
  }
  const file = await fileTextOf(runtime, real);
  if (file === undefined) {
    const entries = await runtime.files.list(real);
    runtime.out.stdout(entries.length === 0 ? `${real} is an empty folder` : entries.join('\n'));
    return EXIT.ok;
  }
  const lines = printedLines(keptLines(file.text, range, pattern));
  const note = file.longer ? [`[read only the first ${VIEW_READ_BYTES} bytes of ${real}]`] : [];
  await writeRedacted(runtime, guard, [...lines, ...note].join('\n'), { tool: 'view', session: namedCallerOf(args.flags, runtime.env) });
  return EXIT.ok;
}

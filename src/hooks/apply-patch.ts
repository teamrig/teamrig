/**
 * A `patch` tool's text, read into the file operations it asks for, with the grammar a host parses it by.
 *
 * Two grammars share one module so the adapters cannot drift into two copies: a strict one whose trim set is Rust's
 * Unicode White_Space (`strict`), and a JavaScript-trim one (`word`) matching a host parser that trims paths on both
 * sides, strips any word heredoc delimiter with or without `cat`, and reads the environment id and move marker in
 * their own places. Each adapter passes its own trim set. A patch this reader cannot read is refused with a reason,
 * never passed on as a file with no path.
 *
 * It reads the text only: a path comes back as written, relative or absolute, and resolving it against the call's
 * working folder is the caller's job.
 */

/** One file a patch touches. `addedLines` and `removedLines` are the `+` and `-` lines, without their sign. */
export type PatchOperation =
  | { readonly kind: 'add'; readonly path: string; readonly addedLines: readonly string[] }
  | { readonly kind: 'delete'; readonly path: string }
  | {
      readonly kind: 'update';
      readonly path: string;
      /** Where the file moves to, when the patch renames it. */
      readonly moveTo?: string;
      readonly addedLines: readonly string[];
      readonly removedLines: readonly string[];
    };

/** A patch read whole, or why it cannot be read. */
export type PatchReading =
  | { readonly ok: true; readonly operations: readonly PatchOperation[]; readonly environmentId?: string }
  | { readonly ok: false; readonly reason: string };

/** Which grammar and white-space set a host's patch parser uses. */
export interface PatchSyntax {
  readonly grammar: 'strict' | 'word';
  readonly trim: (text: string) => string;
  readonly trimEnd: (text: string) => string;
}

const BEGIN_PATCH = '*** Begin Patch';
const END_PATCH = '*** End Patch';
const ADD_FILE = '*** Add File: ';
const DELETE_FILE = '*** Delete File: ';
const UPDATE_FILE = '*** Update File: ';
const MOVE_TO = '*** Move to: ';
const END_OF_FILE = '*** End of File';
const ENVIRONMENT_ID = '*** Environment ID:';
const CONTEXT = '@@ ';
const EMPTY_CONTEXT = '@@';
const HEREDOC_OPENERS: ReadonlySet<string> = new Set(['<<EOF', "<<'EOF'", '<<"EOF"']);

const FIRST_LINE = `The first line of the patch must be '${BEGIN_PATCH}'`;
const LAST_LINE = `The last line of the patch must be '${END_PATCH}'`;
const NO_LINES = 'Update hunk does not contain any lines';

class UnreadablePatch extends Error {}

function invalidHunk(message: string, lineNumber: number): UnreadablePatch {
  return new UnreadablePatch(`invalid hunk at line ${lineNumber}, ${message}`);
}

function invalidPatch(message: string): UnreadablePatch {
  return new UnreadablePatch(`invalid patch: ${message}`);
}

function notAHeader(trimmed: string, lineNumber: number): UnreadablePatch {
  return invalidHunk(
    `'${trimmed}' is not a valid hunk header. Valid hunk headers: '*** Add File: {path}', '*** Delete File: {path}', '*** Update File: {path}'`,
    lineNumber,
  );
}

function unexpectedLine(line: string, lineNumber: number): UnreadablePatch {
  return invalidHunk(
    `Unexpected line found in update hunk: '${line}'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)`,
    lineNumber,
  );
}

function contextMarkerExpected(line: string, lineNumber: number): UnreadablePatch {
  return invalidHunk(`Expected update hunk to start with a @@ context marker, got: '${line}'`, lineNumber);
}

function reasonOf(error: unknown): PatchReading | undefined {
  return error instanceof UnreadablePatch ? { ok: false, reason: error.message } : undefined;
}

interface AddHunk {
  readonly kind: 'add';
  readonly path: string;
  readonly addedLines: string[];
}

interface DeleteHunk {
  readonly kind: 'delete';
  readonly path: string;
}

/** An update hunk as it is read: its chunks are counted, and the last one's state kept, for the strict refusals. */
interface UpdateHunk {
  readonly kind: 'update';
  readonly path: string;
  readonly lineNumber: number;
  moveTo: string | undefined;
  readonly addedLines: string[];
  readonly removedLines: string[];
  chunks: number;
  lastChunkLines: number;
  lastChunkEndsFile: boolean;
}

type Hunk = AddHunk | DeleteHunk | UpdateHunk;

/** Where the strict reader is in the patch; a hunk that takes more lines is carried with its mode. */
type Mode =
  | { readonly kind: 'not-started' | 'started' | 'delete' | 'ended' }
  | { readonly kind: 'add'; readonly hunk: AddHunk }
  | { readonly kind: 'update'; readonly hunk: UpdateHunk };

interface Reader {
  mode: Mode;
  readonly hunks: Hunk[];
  environmentId: string | undefined;
}

function withoutCarriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/** The strict grammar's lines between its begin and end markers, both kept, a heredoc wrapper around them taken off. */
function strictPatchLines(patch: string, syntax: PatchSyntax): readonly string[] {
  const trimmed = syntax.trim(patch);
  const lines = trimmed === '' ? [] : trimmed.split('\n').map(withoutCarriageReturn);
  const unbounded = strictBoundaryFault(lines, syntax);
  if (unbounded === undefined) {
    return lines;
  }
  const first = lines[0];
  const last = lines.at(-1);
  if (lines.length < 4 || first === undefined || last === undefined || !HEREDOC_OPENERS.has(first) || !last.endsWith('EOF')) {
    throw invalidPatch(unbounded);
  }
  const inner = lines.slice(1, -1);
  const innerFault = strictBoundaryFault(inner, syntax);
  if (innerFault !== undefined) {
    throw invalidPatch(innerFault);
  }
  return inner;
}

/** What is wrong with the first or the last line of the strict grammar; undefined when they are the two markers. */
function strictBoundaryFault(lines: readonly string[], syntax: PatchSyntax): string | undefined {
  const first = lines[0];
  const last = lines.at(-1);
  if (first === undefined || last === undefined) {
    return LAST_LINE;
  }
  if (syntax.trim(first) !== BEGIN_PATCH) {
    return FIRST_LINE;
  }
  return syntax.trim(last) === END_PATCH ? undefined : LAST_LINE;
}

function closeUpdateHunk(reader: Reader, closingLine: string, lineNumber: number): void {
  if (reader.mode.kind !== 'update') {
    return;
  }
  const { hunk } = reader.mode;
  if (hunk.chunks === 0) {
    throw invalidHunk(`Update file hunk for path '${hunk.path}' is empty`, hunk.lineNumber);
  }
  if (hunk.lastChunkLines === 0) {
    throw closingLine === END_PATCH ? invalidHunk(NO_LINES, lineNumber) : unexpectedLine(closingLine, lineNumber);
  }
}

function takeStrictHeader(reader: Reader, text: string, lineNumber: number, syntax: PatchSyntax): boolean {
  if (reader.mode.kind === 'started' && text.startsWith(ENVIRONMENT_ID)) {
    if (reader.environmentId !== undefined) {
      throw invalidPatch('apply_patch environment_id cannot be specified more than once');
    }
    const environmentId = syntax.trim(text.slice(ENVIRONMENT_ID.length));
    if (environmentId === '') {
      throw invalidPatch('apply_patch environment_id cannot be empty');
    }
    reader.environmentId = environmentId;
    return true;
  }
  if (text === END_PATCH) {
    closeUpdateHunk(reader, text, lineNumber);
    reader.mode = { kind: 'ended' };
    return true;
  }
  if (text.startsWith(ADD_FILE)) {
    closeUpdateHunk(reader, text, lineNumber);
    const hunk: AddHunk = { kind: 'add', path: text.slice(ADD_FILE.length), addedLines: [] };
    reader.hunks.push(hunk);
    reader.mode = { kind: 'add', hunk };
    return true;
  }
  if (text.startsWith(DELETE_FILE)) {
    closeUpdateHunk(reader, text, lineNumber);
    reader.hunks.push({ kind: 'delete', path: text.slice(DELETE_FILE.length) });
    reader.mode = { kind: 'delete' };
    return true;
  }
  if (text.startsWith(UPDATE_FILE)) {
    closeUpdateHunk(reader, text, lineNumber);
    const hunk: UpdateHunk = {
      kind: 'update',
      path: text.slice(UPDATE_FILE.length),
      lineNumber,
      moveTo: undefined,
      addedLines: [],
      removedLines: [],
      chunks: 0,
      lastChunkLines: 0,
      lastChunkEndsFile: false,
    };
    reader.hunks.push(hunk);
    reader.mode = { kind: 'update', hunk };
    return true;
  }
  return false;
}

function openChunk(hunk: UpdateHunk): void {
  hunk.chunks += 1;
  hunk.lastChunkLines = 0;
  hunk.lastChunkEndsFile = false;
}

function countChunkLine(hunk: UpdateHunk): void {
  if (hunk.chunks === 0) {
    openChunk(hunk);
  }
  hunk.lastChunkLines += 1;
}

function readStrictUpdateLine(hunk: UpdateHunk, line: string, lineNumber: number, syntax: PatchSyntax): void {
  const updateLine = syntax.trimEnd(line);
  const contextMarker = updateLine === EMPTY_CONTEXT || updateLine.startsWith(CONTEXT);
  if (hunk.chunks > 0 && hunk.lastChunkEndsFile) {
    if (updateLine === '') {
      return;
    }
    if (!contextMarker) {
      throw contextMarkerExpected(line, lineNumber);
    }
  }
  if (hunk.chunks === 0 && hunk.moveTo === undefined && updateLine.startsWith(MOVE_TO)) {
    hunk.moveTo = updateLine.slice(MOVE_TO.length);
    return;
  }
  const lastChunkEmpty = hunk.chunks > 0 && hunk.lastChunkLines === 0;
  if (contextMarker) {
    if (lastChunkEmpty) {
      throw unexpectedLine(line, lineNumber);
    }
    openChunk(hunk);
    return;
  }
  if (updateLine === END_OF_FILE) {
    if (lastChunkEmpty) {
      throw invalidHunk(NO_LINES, lineNumber);
    }
    hunk.lastChunkEndsFile = hunk.chunks > 0;
    return;
  }
  if (line === '' || line.startsWith(' ')) {
    countChunkLine(hunk);
    return;
  }
  if (line.startsWith('+')) {
    countChunkLine(hunk);
    hunk.addedLines.push(line.slice(1));
    return;
  }
  if (line.startsWith('-')) {
    countChunkLine(hunk);
    hunk.removedLines.push(line.slice(1));
    return;
  }
  throw hunk.chunks > 0 && hunk.lastChunkLines > 0 ? contextMarkerExpected(line, lineNumber) : unexpectedLine(line, lineNumber);
}

function readStrictLine(reader: Reader, line: string, lineNumber: number, syntax: PatchSyntax): void {
  const trimmed = syntax.trim(line);
  const { mode } = reader;
  if (mode.kind === 'not-started') {
    reader.mode = { kind: 'started' };
    return;
  }
  if (mode.kind === 'ended') {
    if (trimmed !== '') {
      throw invalidPatch(LAST_LINE);
    }
    return;
  }
  if (mode.kind === 'update') {
    if (!takeStrictHeader(reader, syntax.trimEnd(line), lineNumber, syntax)) {
      readStrictUpdateLine(mode.hunk, line, lineNumber, syntax);
    }
    return;
  }
  if (takeStrictHeader(reader, trimmed, lineNumber, syntax)) {
    return;
  }
  if (mode.kind === 'add' && line.startsWith('+')) {
    mode.hunk.addedLines.push(line.slice(1));
    return;
  }
  throw notAHeader(trimmed, lineNumber);
}

function strictOperationOf(hunk: Hunk): PatchOperation {
  if (hunk.kind !== 'update') {
    return hunk;
  }
  const { path, addedLines, removedLines, moveTo } = hunk;
  return { kind: 'update', path, addedLines, removedLines, ...(moveTo === undefined ? {} : { moveTo }) };
}

function readStrictPatch(patch: string, syntax: PatchSyntax): PatchReading {
  const reader: Reader = { mode: { kind: 'not-started' }, hunks: [], environmentId: undefined };
  try {
    const lines = strictPatchLines(patch, syntax);
    lines.slice(0, -1).forEach((line, index) => readStrictLine(reader, withoutCarriageReturn(line), index + 1, syntax));
    closeUpdateHunk(reader, END_PATCH, lines.length);
  } catch (error) {
    const failed = reasonOf(error);
    if (failed !== undefined) return failed;
    throw error;
  }
  const operations = reader.hunks.map(strictOperationOf);
  return reader.environmentId === undefined ? { ok: true, operations } : { ok: true, operations, environmentId: reader.environmentId };
}

/** A word heredoc delimiter (`<<EOF`, `<<'DONE'`, `cat <<"X"`) around a whole patch is taken off. */
function stripWordHeredoc(input: string): string {
  return input.match(/^(?:cat\s+)?<<(['"]?)(\w+)\1\s*\n([\s\S]*?)\n\2\s*$/u)?.[3] ?? input;
}

function isWordBoundary(line: string): boolean {
  return (
    line === END_PATCH ||
    line.startsWith(ADD_FILE) ||
    line.startsWith(DELETE_FILE) ||
    line.startsWith(UPDATE_FILE)
  );
}

interface WordChunk {
  readonly oldLines: string[];
  readonly newLines: string[];
  readonly added: string[];
  readonly removed: string[];
}

function parseWordAdd(lines: readonly string[], start: number, end: number, path: string, syntax: PatchSyntax): { content: readonly string[]; next: number } {
  const addedLines: string[] = [];
  let index = start;
  while (index < end && !isWordBoundary(syntax.trim(lines[index] ?? ''))) {
    const raw = lines[index] ?? '';
    if (!raw.startsWith('+')) {
      const line = syntax.trim(raw);
      throw invalidHunk(`Invalid Add File line for '${path}': expected a line starting with '+', got '${line}'`, index + 1);
    }
    addedLines.push(raw.slice(1));
    index += 1;
  }
  return { content: addedLines, next: index };
}

function parseWordUpdate(
  lines: readonly string[],
  start: number,
  end: number,
  path: string,
  hunk: number,
  syntax: PatchSyntax,
): { addedLines: readonly string[]; removedLines: readonly string[]; next: number } {
  const chunks: WordChunk[] = [];
  let index = start;
  let afterEndOfFile = false;
  while (index < end) {
    const line = lines[index] ?? '';
    const updateLine = syntax.trimEnd(line);
    if (afterEndOfFile) {
      if (updateLine === '') {
        index += 1;
        continue;
      }
      if (updateLine === EMPTY_CONTEXT || updateLine.startsWith(CONTEXT)) {
        afterEndOfFile = false;
      } else if (isWordBoundary(updateLine)) {
        break;
      } else {
        throw contextMarkerExpected(line, index + 1);
      }
    }
    if (updateLine === END_OF_FILE) {
      const chunk = chunks.at(-1);
      if (chunk !== undefined && chunk.oldLines.length === 0 && chunk.newLines.length === 0) {
        throw invalidHunk(NO_LINES, index + 1);
      }
      if (chunk !== undefined) {
        afterEndOfFile = true;
      }
      index += 1;
      continue;
    }
    if (isWordBoundary(updateLine)) {
      break;
    }
    if (updateLine === EMPTY_CONTEXT || updateLine.startsWith(CONTEXT)) {
      const previous = chunks.at(-1);
      if (previous !== undefined && previous.oldLines.length === 0 && previous.newLines.length === 0) {
        throw unexpectedLine(line, index + 1);
      }
      chunks.push({ oldLines: [], newLines: [], added: [], removed: [] });
      index += 1;
      continue;
    }
    if (chunks.length === 0) {
      chunks.push({ oldLines: [], newLines: [], added: [], removed: [] });
    }
    const chunk = chunks.at(-1);
    if (chunk === undefined) {
      throw unexpectedLine(line, index + 1);
    }
    if (line === '') {
      chunk.oldLines.push('');
      chunk.newLines.push('');
      index += 1;
      continue;
    }
    if (line.startsWith(' ')) {
      chunk.oldLines.push(line.slice(1));
      chunk.newLines.push(line.slice(1));
      index += 1;
      continue;
    }
    if (line.startsWith('-')) {
      chunk.oldLines.push(line.slice(1));
      chunk.removed.push(line.slice(1));
      index += 1;
      continue;
    }
    if (line.startsWith('+')) {
      chunk.newLines.push(line.slice(1));
      chunk.added.push(line.slice(1));
      index += 1;
      continue;
    }
    const populated = chunk.oldLines.length > 0 || chunk.newLines.length > 0;
    throw populated ? contextMarkerExpected(line, index + 1) : unexpectedLine(line, index + 1);
  }
  if (chunks.length === 0) {
    throw invalidHunk(`Update file hunk for path '${path}' is empty`, hunk + 1);
  }
  const last = chunks.at(-1);
  if (last !== undefined && last.oldLines.length === 0 && last.newLines.length === 0) {
    const line = syntax.trim(lines[index] ?? '');
    throw invalidHunk(
      line === END_PATCH
        ? NO_LINES
        : `Unexpected line found in update hunk: '${line}'. Every line should start with ' ' (context line), '+' (added line), or '-' (removed line)`,
      index + 1,
    );
  }
  return {
    addedLines: chunks.flatMap((chunk) => chunk.added),
    removedLines: chunks.flatMap((chunk) => chunk.removed),
    next: index,
  };
}

function readWordPatch(patch: string, syntax: PatchSyntax): PatchReading {
  try {
    const lines = stripWordHeredoc(syntax.trim(patch))
      .split('\n')
      .map(withoutCarriageReturn);
    const first = lines[0];
    const last = lines.at(-1);
    if (first === undefined || syntax.trim(first) !== BEGIN_PATCH) {
      throw invalidPatch(FIRST_LINE);
    }
    if (last === undefined || syntax.trim(last) !== END_PATCH || lines.length < 2) {
      throw invalidPatch(LAST_LINE);
    }
    const begin = 0;
    const end = lines.length - 1;
    const hunks: PatchOperation[] = [];
    let environmentId: string | undefined;
    let index = begin + 1;
    while (index < end) {
      const line = lines[index] ?? '';
      const header = syntax.trim(line);
      if (index === begin + 1 && header.startsWith(ENVIRONMENT_ID) && syntax.trim(header.slice(ENVIRONMENT_ID.length)) !== '') {
        environmentId = syntax.trim(header.slice(ENVIRONMENT_ID.length));
        index += 1;
        continue;
      }
      if (header.startsWith(ADD_FILE)) {
        const path = syntax.trim(header.slice(ADD_FILE.length));
        const parsed = parseWordAdd(lines, index + 1, end, path, syntax);
        hunks.push({ kind: 'add', path, addedLines: parsed.content });
        index = parsed.next;
        continue;
      }
      if (header.startsWith(DELETE_FILE)) {
        const path = syntax.trim(header.slice(DELETE_FILE.length));
        const next = lines[index + 1] === undefined ? undefined : syntax.trim(lines[index + 1] ?? '');
        if (index + 1 < end && next !== undefined && !isWordBoundary(next)) {
          if (next.startsWith('*** ')) {
            throw invalidHunk(`'${next}' is not a valid hunk header. Valid hunk headers: '*** Add File: {path}', '*** Delete File: {path}', '*** Update File: {path}'`, index + 2);
          }
          throw invalidHunk(`Unexpected line after Delete File '${path}': '${next}'. Delete hunks do not contain body lines`, index + 2);
        }
        hunks.push({ kind: 'delete', path });
        index += 1;
        continue;
      }
      if (header.startsWith(UPDATE_FILE)) {
        const path = syntax.trim(header.slice(UPDATE_FILE.length));
        let next = index + 1;
        let moveTo: string | undefined;
        while (next < lines.length && syntax.trimEnd(lines[next] ?? '') === END_OF_FILE) {
          next += 1;
        }
        const move = lines[next] === undefined ? undefined : syntax.trimEnd(lines[next] ?? '');
        if (move === '*** Move to:' || (move !== undefined && move.startsWith(MOVE_TO))) {
          moveTo = syntax.trim(move.slice(MOVE_TO.length));
          if (moveTo === '') {
            throw invalidHunk(`Move destination for '${path}' must not be empty`, next + 1);
          }
          next += 1;
        }
        const parsed = parseWordUpdate(lines, next, end, path, index, syntax);
        hunks.push(
          moveTo === undefined
            ? { kind: 'update', path, addedLines: parsed.addedLines, removedLines: parsed.removedLines }
            : { kind: 'update', path, moveTo, addedLines: parsed.addedLines, removedLines: parsed.removedLines },
        );
        index = parsed.next;
        continue;
      }
      throw notAHeader(header, index + 1);
    }
    return environmentId === undefined ? { ok: true, operations: hunks } : { ok: true, operations: hunks, environmentId };
  } catch (error) {
    const failed = reasonOf(error);
    if (failed !== undefined) return failed;
    throw error;
  }
}

/** Reads a host's patch text with its grammar and trim set, or says why it cannot be read. */
export function readApplyPatch(patch: string, syntax: PatchSyntax): PatchReading {
  return syntax.grammar === 'strict' ? readStrictPatch(patch, syntax) : readWordPatch(patch, syntax);
}

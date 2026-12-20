import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/**
 * A run reads its caller's environment, folder and parent process from its NodeProcessContext (node-main.ts), never
 * from `process` (T7567): a resident teamrig answers many sessions' hooks in one process, where `process.env`,
 * `process.cwd()` and `process.ppid` are its own and not the session's, so a read of them would judge one session by
 * another's values. A read that means the running process itself (an entry script, the own context, a machine-wide
 * value) carries `Own process on purpose: <why>` in a comment on it or on a declaration around it.
 */

const MARK = 'Own process on purpose:';
const SRC = fileURLToPath(new URL('..', import.meta.url));
/** Fakes and helpers for specs, which run in their own process. */
const SKIPPED_DIRS = new Set(['testing']);

/** `process.env`, `process.ppid` or `process.cwd` (read or called), with `process` the global. */
function isCallerRead(node: ts.Node): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'process' &&
    ['env', 'ppid', 'cwd'].includes(node.name.text)
  );
}

/** True when a comment before `node` or before any node around it carries the mark. */
function isMarked(node: ts.Node, file: ts.SourceFile): boolean {
  for (let at: ts.Node | undefined = node; at !== undefined; at = at.parent) {
    const comments = ts.getLeadingCommentRanges(file.text, at.getFullStart()) ?? [];
    if (comments.some((range) => file.text.slice(range.pos, range.end).includes(MARK))) {
      return true;
    }
  }
  return false;
}

/** `file:line process.<name>` of each unmarked read of the caller's values from `process` in `source`. */
export function unmarkedReads(fileName: string, source: string): readonly string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (isCallerRead(node) && ts.isPropertyAccessExpression(node) && !isMarked(node, file)) {
      found.push(`${fileName}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1} process.${node.name.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Every non-spec TypeScript source under `dir`, but those in a skipped folder. */
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_DIRS.has(entry.name) ? [] : sourcesUnder(path);
    }
    return entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('reads of the caller from process', () => {
  it('finds a read of process.env, process.cwd() or process.ppid and passes one marked on it or around it', () => {
    const source = [
      'const a = process.env.HOME;',
      'const b = process.cwd();',
      'const c = process.ppid;',
      'const d = process.pid;',
      '// Own process on purpose: the entry script.',
      'const e = process.env;',
      '/** Own process on purpose: the own context. */',
      'function own() {',
      '  return process.cwd();',
      '}',
      'const f = "process.env.HOME";',
      '// process.env.HOME in a comment',
      'const g = other.process.env;',
    ].join('\n');
    assert.deepEqual(unmarkedReads('x.ts', source), ['x.ts:1 process.env', 'x.ts:2 process.cwd', 'x.ts:3 process.ppid']);
  });

  it('no source of src reads the caller from process unmarked', () => {
    const found = sourcesUnder(SRC).flatMap((path) => unmarkedReads(relative(SRC, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')));
    assert.deepEqual(found, []);
  });
});

import type { DbClientVocabulary, DbWriteGuardConfig } from '../config/types.ts';

/**
 * The writes a piece of database code names: document-shell code, Node code that loads a client the team names, key-value
 * commands and SQL. Each scan returns the distinct names it found, in the order it first met them; none means the
 * text only reads, as far as its words show.
 */

/** Document-shell methods that change stored data, `db.c.update(...)` and the older `insert`, `remove` and `save` too. */
const DOCUMENT_SHELL_WRITE =
  /\.\s*(insert(?:One|Many)?|update(?:One|Many)?|replaceOne|delete(?:One|Many)|remove|save|findOneAnd(?:Update|Replace|Delete)|findAndModify|bulkWrite|drop(?:Database|Indexes|Index|SearchIndex)?|renameCollection|createIndex(?:es)?|createCollection|runCommand|adminCommand)\s*\(/g;

/**
 * Document-client calls that change stored data. The shell's older `insert`, `update` and `remove`, and its
 * `runCommand`, are left out: Node code shares those names (a hash's `update`, a list's `remove`).
 */
const DOCUMENT_CLIENT_WRITE =
  /\.\s*(insert(?:One|Many)|update(?:One|Many)|replaceOne|delete(?:One|Many)|save|findOneAnd(?:Update|Replace|Delete|Remove)|findByIdAnd(?:Update|Replace|Delete|Remove)|bulkWrite|drop(?:Database|Indexes|Index|SearchIndex|Collection)?|renameCollection|createIndex(?:es)?|createCollection)\s*\(/g;

/** A model's `Model.create(...)`, but not `Object.create(...)`. */
const MODEL_CREATE = /(?<!\bObject)\.\s*(create)\s*\(/g;

/** Aggregation stages that write their result to a collection. */
const WRITE_STAGE = /\$(out|merge)\b/g;

/**
 * Key-value commands that change stored data. A Node client names them in any case (`hset`, `hSet`), a command-line
 * client in any case too, so the set holds them upper case.
 */
const KEY_VALUE_WRITES: ReadonlySet<string> = new Set([
  'APPEND', 'BITOP', 'BLMOVE', 'COPY', 'DECR', 'DECRBY', 'DEL', 'EVAL', 'EVALSHA', 'EXPIRE', 'EXPIREAT', 'FCALL',
  'FLUSHALL', 'FLUSHDB', 'GEOADD', 'GETDEL', 'GETEX', 'GETSET', 'HDEL', 'HINCRBY', 'HINCRBYFLOAT', 'HMSET', 'HSET',
  'HSETNX', 'INCR', 'INCRBY', 'INCRBYFLOAT', 'JSON.DEL', 'JSON.SET', 'LINSERT', 'LMOVE', 'LPOP', 'LPUSH', 'LPUSHX',
  'LREM', 'LSET', 'LTRIM', 'MIGRATE', 'MOVE', 'MSET', 'MSETNX', 'PERSIST', 'PEXPIRE', 'PEXPIREAT', 'PFADD', 'PFMERGE',
  'PSETEX', 'RENAME', 'RENAMENX', 'RESTORE', 'RPOP', 'RPOPLPUSH', 'RPUSH', 'RPUSHX', 'SADD', 'SDIFFSTORE', 'SET',
  'SETBIT', 'SETEX', 'SETNX', 'SETRANGE', 'SINTERSTORE', 'SMOVE', 'SPOP', 'SREM', 'SUNIONSTORE', 'SWAPDB', 'UNLINK',
  'XACK', 'XADD', 'XAUTOCLAIM', 'XCLAIM', 'XDEL', 'XGROUP', 'XSETID', 'XTRIM', 'ZADD', 'ZDIFFSTORE', 'ZINCRBY',
  'ZINTERSTORE', 'ZPOPMAX', 'ZPOPMIN', 'ZRANGESTORE', 'ZREM', 'ZREMRANGEBYLEX', 'ZREMRANGEBYRANK',
  'ZREMRANGEBYSCORE', 'ZUNIONSTORE',
]);

/**
 * Key-value writes whose names other Node objects share (a Map's `set`, fs's `unlink`, `rename`, `copy` and
 * `appendFile`'s kin, a script's `eval`): in Node code they count only on a receiver named like a client.
 */
export const SHARED_METHOD_NAMES: ReadonlySet<string> = new Set(['APPEND', 'COPY', 'EVAL', 'MOVE', 'RENAME', 'RESTORE', 'SET', 'UNLINK']);

/**
 * A method call in Node code, with the name it is called on: `cache` in `this.cache.del(`, none in `.multi().del(`.
 * Only a JSON module's methods (`client.json.set(`) take a dotted name. The receiver starts after no name character,
 * `$` included: a `\b` start lets each `$` of a long `a$a$...` run start a new try, which takes time quadratic in the
 * run's length.
 */
const METHOD_CALL = /(?:(?<![\w$])([A-Za-z_$][\w$]*)\s*)?\.\s*((?:json\.)?[A-Za-z]+)\s*\(/g;

/** The word that marks a key-value client in a receiver's name whatever the team adds: `client`, `cacheClient`. */
const BUILT_IN_RECEIVER = 'client';

/** A command a Lua script runs through its host's call function: `kv.call('DEL', ...)`, `kv.pcall("set", ...)`. */
const LUA_CALL = /\b[A-Za-z_]\w*\.p?call\s*\(\s*['"]([A-Za-z.]+)['"]/g;

/** A module Node code loads: `require('x')`, `import('x')`, `from 'x'`, `import 'x'`. */
const MODULE_LOAD = /(?:require\s*\(\s*|import\s*\(\s*|\bfrom\s+|\bimport\s+)['"]([^'"]+)['"]/g;

/** SQL statements that change stored data or its schema; `REPLACE` and `MERGE` only as `... INTO`, not the string function. */
const SQL_WRITE = /\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER|CREATE|GRANT|REVOKE|(?:REPLACE|MERGE)(?=\s+INTO\b))\b/gi;

/** The team's rules for Node code: the client modules whose calls write, and the words that name a key-value client. */
export type ClientRules = Pick<DbWriteGuardConfig, 'nodeClients' | 'clientReceivers'>;

/** The distinct matches of `pattern`'s first group in `text`, in the order first met, each through `name`. */
function namesOf(text: string, pattern: RegExp, name: (match: string) => string = (match) => match): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(pattern)) {
    const group = match[1];
    if (group !== undefined) {
      found.add(name(group));
    }
  }
  return [...found];
}

/** The writes document-shell code names: `db.c.deleteMany(...)`, `db.c.aggregate([{ $out: 'x' }])`. */
export function documentShellWritesIn(code: string): string[] {
  return [...namesOf(code, DOCUMENT_SHELL_WRITE), ...namesOf(code, WRITE_STAGE, (stage) => `$${stage}`)];
}

/** True when `name`, in any case, is a key-value command that changes stored data. */
export function isKeyValueWrite(name: string): boolean {
  return KEY_VALUE_WRITES.has(name.toUpperCase());
}

/** The key-value writes a command stream runs, one command a line (`echo "DEL x" | kvcli`), upper case. */
export function keyValueCommandWritesIn(text: string): string[] {
  const commands = text.split(/\r?\n/).map((line) => line.trim().split(/\s+/)[0] ?? '');
  return [...new Set(commands.filter(isKeyValueWrite).map((command) => command.toUpperCase()))];
}

/** The key-value writes a Lua script runs through its host's `call` or `pcall`, upper case. */
export function luaWritesIn(script: string): string[] {
  return namesOf(script, LUA_CALL, (command) => command.toUpperCase()).filter(isKeyValueWrite);
}

/**
 * The SQL client a text goes to, which sets how its quotes, comments and backslash commands are read. `unknown` is a
 * program whose server's dialect the guard does not know, such as one a team lists: its text is matched whole,
 * comments included, since a server that quotes its own way may run what the three known ones read as a comment.
 */
export type SqlClient = 'psql' | 'mysql' | 'sqlite' | 'unknown';

/** How one setting of a server reads the quotes and comments of a SQL text. */
interface SqlReading {
  /** A backslash escapes the next character in a `'...'` or `"..."` string (MySQL, or PostgreSQL with standard_conforming_strings off). */
  readonly backslashEscapes: boolean;
  /** A `/*` inside a block comment opens a nested one (PostgreSQL); else the first `*\/` ends it. */
  readonly nestedComments: boolean;
  /** `` `name` `` quotes a name (MySQL, SQLite). */
  readonly backticks: boolean;
  /** `[name]` quotes a name (SQLite). */
  readonly brackets: boolean;
  /** PostgreSQL's dollar-quoted bodies and `E'...'` strings. */
  readonly postgres: boolean;
  /** `--` opens a comment only before a blank or a control character, or at the end (MySQL: `1--1` is arithmetic). */
  readonly dashNeedsSpace: boolean;
  /** psql's backslash commands: the text of a print command is no SQL. */
  readonly psqlCommands: boolean;
}

/**
 * Each client's readings, each tried in turn: a comment is skipped only where every reading agrees the text is one,
 * so a setting that reads a quote or comment its own way can hide no write it runs.
 */
const SQL_READINGS: Readonly<Record<Exclude<SqlClient, 'unknown'>, readonly SqlReading[]>> = {
  psql: [false, true].map((backslashEscapes) => ({
    backslashEscapes, nestedComments: true, backticks: false, brackets: false, postgres: true, dashNeedsSpace: false, psqlCommands: true,
  })),
  mysql: [false, true].map((backslashEscapes) => ({
    backslashEscapes, nestedComments: false, backticks: true, brackets: false, postgres: false, dashNeedsSpace: true, psqlCommands: false,
  })),
  sqlite: [{
    backslashEscapes: false, nestedComments: false, backticks: true, brackets: true, postgres: false, dashNeedsSpace: false, psqlCommands: false,
  }],
};

/** A block comment a server runs: MySQL's `/*!` and MariaDB's `/*M!`. */
const RUN_COMMENT = /\/\*M?!/y;

/** A psql meta-command that only prints its text: `\echo`, `\qecho`, `\warn`, the name whole. */
const PSQL_PRINT = /\\(?:echo|qecho|warn)(?![A-Za-z])/y;

/** A dollar quote's opening tag, `$$` or `$tag$`; a tag starts with no digit, so `$1` is a parameter. */
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-￿][\w\u0080-￿]*)?\$/y;

/** A character that continues a name, so a `$` after it is part of that name, not a dollar quote. */
const NAME_CHARACTER = /[\w$\u0080-￿]/;

/** The index just past a quoted run that opens at `start` and closes at `close`; a doubled close stays inside it. */
function quotedEnd(sql: string, start: number, close: string, backslash: boolean): number {
  let at = start + 1;
  while (at < sql.length) {
    const character = sql[at];
    if (backslash && character === '\\') {
      at += 2;
    } else if (character === close) {
      if (sql[at + 1] !== close) {
        return at + 1;
      }
      at += 2;
    } else {
      at += 1;
    }
  }
  return sql.length;
}

/** The index just past a block comment that opens at `start`, nested ones too when the reading nests them. */
function blockCommentEnd(sql: string, start: number, nested: boolean): number {
  let depth = 1;
  let at = start + 2;
  while (at < sql.length) {
    if (sql.startsWith('*/', at)) {
      depth -= 1;
      at += 2;
      if (depth === 0) {
        return at;
      }
    } else if (nested && sql.startsWith('/*', at)) {
      depth += 1;
      at += 2;
    } else {
      at += 1;
    }
  }
  return sql.length;
}

/**
 * The text a server runs, as one reading sees it: `--` and block comments and the text of a psql print meta-command
 * become a space. Strings, quoted names and dollar-quoted bodies stay: `\gexec` runs a string as SQL, and a body is
 * code. MySQL's `/*! ... *\/` and MariaDB's `/*M! ... *\/` stay too, since they run.
 */
function sqlRunText(sql: string, reading: SqlReading): string {
  let kept = '';
  let from = 0;
  let at = 0;
  const skip = (end: number): void => {
    kept += `${sql.slice(from, at)} `;
    at = end;
    from = end;
  };
  while (at < sql.length) {
    const character = sql[at];
    const next = sql[at + 1];
    if (character === "'") {
      const escapeString = reading.postgres && (sql[at - 1] === 'E' || sql[at - 1] === 'e') && !NAME_CHARACTER.test(sql[at - 2] ?? '');
      at = quotedEnd(sql, at, "'", reading.backslashEscapes || escapeString);
    } else if (character === '"') {
      at = quotedEnd(sql, at, '"', reading.backslashEscapes);
    } else if (character === '`' && reading.backticks) {
      at = quotedEnd(sql, at, '`', false);
    } else if (character === '[' && reading.brackets) {
      at = quotedEnd(sql, at, ']', false);
    } else if (character === '$' && reading.postgres && !NAME_CHARACTER.test(sql[at - 1] ?? '')) {
      DOLLAR_TAG.lastIndex = at;
      const tag = DOLLAR_TAG.exec(sql)?.[0];
      if (tag === undefined) {
        at += 1;
      } else {
        const close = sql.indexOf(tag, at + tag.length);
        at = close === -1 ? sql.length : close + tag.length;
      }
    } else if (character === '-' && next === '-' && (!reading.dashNeedsSpace || (sql.charCodeAt(at + 2) || 0) <= 0x20)) {
      // A carriage return ends the comment as a newline does.
      let end = at + 2;
      while (end < sql.length && sql[end] !== '\n' && sql[end] !== '\r') {
        end += 1;
      }
      skip(end);
    } else if (character === '/' && next === '*' && !runComment(sql, at)) {
      skip(blockCommentEnd(sql, at, reading.nestedComments));
    } else if (character === '\\' && reading.psqlCommands && psqlPrint(sql, at)) {
      // Its text ends at the line's end or the next backslash, after which `\\` or a meta-command such as `\gexec`
      // runs, or at a backquote, whose text psql runs as a shell command.
      let end = PSQL_PRINT.lastIndex;
      while (end < sql.length && !'\\\n\r`'.includes(sql[end] ?? '')) {
        end += 1;
      }
      skip(end);
    } else {
      at += 1;
    }
  }
  return kept + sql.slice(from);
}

/** True for a block comment at `at` that a server runs. */
function runComment(sql: string, at: number): boolean {
  RUN_COMMENT.lastIndex = at;
  return RUN_COMMENT.test(sql);
}

/** True for a psql print meta-command at `at`; PSQL_PRINT's lastIndex is then just past its name. */
function psqlPrint(sql: string, at: number): boolean {
  PSQL_PRINT.lastIndex = at;
  return PSQL_PRINT.test(sql);
}

/**
 * The SQL writes a statement list for `client` names, upper case: `DROP` in `DROP TABLE t`. A write word only in a
 * comment, or in the text a psql `\echo` prints, names nothing; a write any of the client's readings runs counts.
 */
export function sqlWritesIn(sql: string, client: SqlClient): string[] {
  if (client === 'unknown') {
    return [...new Set(namesOf(sql, SQL_WRITE, (keyword) => keyword.toUpperCase()))];
  }
  const found = new Set<string>();
  for (const reading of SQL_READINGS[client]) {
    for (const name of namesOf(sqlRunText(sql, reading), SQL_WRITE, (keyword) => keyword.toUpperCase())) {
      found.add(name);
    }
  }
  return [...found];
}

/** The vocabularies of the team's clients Node code loads: a module by its name, or a `module/sub` path under it. */
export function clientVocabulariesIn(code: string, rules: ClientRules): DbClientVocabulary[] {
  const loaded = namesOf(code, MODULE_LOAD);
  const found = new Set<DbClientVocabulary>();
  for (const client of rules.nodeClients) {
    if (loaded.some((spec) => spec === client.module || spec.startsWith(`${client.module}/`))) {
      found.add(client.vocabulary);
    }
  }
  return [...found];
}

/** The key-value writes Node code calls: `cache.hset(`, `client.flushAll(`, and `set` only on a client-named receiver. */
function keyValueClientWritesIn(code: string, receivers: readonly string[]): string[] {
  const words = [BUILT_IN_RECEIVER, ...receivers].map((word) => word.toLowerCase());
  const namedLikeClient = (receiver: string): boolean => words.some((word) => receiver.toLowerCase().includes(word));
  const found = new Set<string>();
  for (const match of code.matchAll(METHOD_CALL)) {
    const [, receiver, method] = match;
    if (method === undefined || !isKeyValueWrite(method)) {
      continue;
    }
    if (!SHARED_METHOD_NAMES.has(method.toUpperCase()) || (receiver !== undefined && namedLikeClient(receiver))) {
      found.add(method);
    }
  }
  return [...found];
}

/**
 * The writes Node code makes through a client the team names and the code loads; none when it loads none, so a
 * script that never touches a database is never read as one.
 */
export function clientWritesIn(code: string, rules: ClientRules): string[] {
  const vocabularies = clientVocabulariesIn(code, rules);
  const found = new Set<string>();
  if (vocabularies.includes('document')) {
    for (const name of [
      ...namesOf(code, DOCUMENT_CLIENT_WRITE),
      ...namesOf(code, MODEL_CREATE),
      ...namesOf(code, WRITE_STAGE, (stage) => `$${stage}`),
    ]) {
      found.add(name);
    }
  }
  if (vocabularies.includes('key-value')) {
    for (const name of keyValueClientWritesIn(code, rules.clientReceivers)) {
      found.add(name);
    }
  }
  return [...found];
}

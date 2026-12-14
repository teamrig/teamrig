import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clientVocabulariesIn,
  clientWritesIn,
  documentShellWritesIn,
  keyValueCommandWritesIn,
  luaWritesIn,
  sqlWritesIn as sqlWritesOfRun,
  type ClientRules,
} from './verbs.ts';
import type { SqlClient } from './sql-run-text.ts';

const DOCUMENT: ClientRules = { nodeClients: [{ module: 'docstore', vocabulary: 'document' }], clientReceivers: [] };
const KEY_VALUE: ClientRules = { nodeClients: [{ module: 'kvstore', vocabulary: 'key-value' }], clientReceivers: [] };
const NONE: ClientRules = { nodeClients: [], clientReceivers: [] };

/** Every write method of the document shell, each of which a spec must read as a write. */
const SHELL_WRITE_METHODS = [
  'insert', 'insertOne', 'insertMany', 'update', 'updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany',
  'remove', 'save', 'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'findAndModify', 'bulkWrite', 'drop',
  'dropDatabase', 'dropIndexes', 'dropIndex', 'dropSearchIndex', 'renameCollection', 'createIndex', 'createIndexes',
  'createCollection', 'runCommand', 'adminCommand',
];

/** Every write method of a Node document client. */
const CLIENT_WRITE_METHODS = [
  'insertOne', 'insertMany', 'updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany', 'save',
  'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'findOneAndRemove', 'findByIdAndUpdate',
  'findByIdAndReplace', 'findByIdAndDelete', 'findByIdAndRemove', 'bulkWrite', 'drop', 'dropDatabase', 'dropIndexes',
  'dropIndex', 'dropSearchIndex', 'dropCollection', 'renameCollection', 'createIndex', 'createIndexes',
  'createCollection',
];

/** Every key-value command that changes stored data. */
const KEY_VALUE_WRITE_COMMANDS = `APPEND BITOP BLMOVE COPY DECR DECRBY DEL EVAL EVALSHA EXPIRE EXPIREAT FCALL FLUSHALL FLUSHDB
  GEOADD GETDEL GETEX GETSET HDEL HINCRBY HINCRBYFLOAT HMSET HSET HSETNX INCR INCRBY INCRBYFLOAT JSON.DEL JSON.SET LINSERT
  LMOVE LPOP LPUSH LPUSHX LREM LSET LTRIM MIGRATE MOVE MSET MSETNX PERSIST PEXPIRE PEXPIREAT PFADD PFMERGE PSETEX RENAME
  RENAMENX RESTORE RPOP RPOPLPUSH RPUSH RPUSHX SADD SDIFFSTORE SET SETBIT SETEX SETNX SETRANGE SINTERSTORE SMOVE SPOP SREM
  SUNIONSTORE SWAPDB UNLINK XACK XADD XAUTOCLAIM XCLAIM XDEL XGROUP XSETID XTRIM ZADD ZDIFFSTORE ZINCRBY ZINTERSTORE
  ZPOPMAX ZPOPMIN ZRANGESTORE ZREM ZREMRANGEBYLEX ZREMRANGEBYRANK ZREMRANGEBYSCORE ZUNIONSTORE`.split(/\s+/);

/** Every SQL statement that writes, with a statement that starts with it. */
const SQL_WRITE_STATEMENTS: ReadonlyArray<readonly [string, string]> = [
  ['INSERT', 'INSERT INTO t VALUES (1)'],
  ['UPDATE', 'UPDATE t SET a = 1'],
  ['DELETE', 'DELETE FROM t'],
  ['DROP', 'DROP TABLE t'],
  ['TRUNCATE', 'TRUNCATE t'],
  ['ALTER', 'ALTER TABLE t ADD COLUMN a int'],
  ['CREATE', 'CREATE TABLE t (a int)'],
  ['GRANT', 'GRANT SELECT ON t TO r'],
  ['REVOKE', 'REVOKE SELECT ON t FROM r'],
  ['REPLACE', 'REPLACE INTO t VALUES (1)'],
  ['MERGE', 'MERGE INTO t USING u ON (1 = 1)'],
];

describe('documentShellWritesIn', () => {
  it('names every write method of the shell', () => {
    for (const method of SHELL_WRITE_METHODS) {
      assert.deepEqual(documentShellWritesIn(`db.a.${method}({})`), [method], method);
    }
  });

  it('reads a writing stage only as a whole word, so an operator that starts like one is a read', () => {
    assert.deepEqual(documentShellWritesIn("db.a.aggregate([{ $project: { x: { $mergeObjects: ['$a', '$b'] } } }])"), []);
  });

  it('names each write method and writing stage once', () => {
    assert.deepEqual(documentShellWritesIn('db.a.deleteMany({}); db.b.updateOne({a:1},{$set:{b:2}}); db.a.deleteMany({x:1})'), ['deleteMany', 'updateOne']);
    assert.deepEqual(documentShellWritesIn("db.a.aggregate([{$match:{}},{$out:'x'}]); db.b.aggregate([{ $merge: { into: 'y' } }])"), ['$out', '$merge']);
    assert.deepEqual(documentShellWritesIn('db.a.drop(); db.dropDatabase(); db.a.renameCollection("b"); db.a.createIndex({ a: 1 })'), [
      'drop',
      'dropDatabase',
      'renameCollection',
      'createIndex',
    ]);
    assert.deepEqual(documentShellWritesIn('db.a.update({}, {}); db.a.insert({}); db.a.remove({}); db.runCommand({ compact: "a" })'), ['update', 'insert', 'remove', 'runCommand']);
  });

  it('names none for reads', () => {
    const reads = 'db.orders.countDocuments({}); db.orders.find({ a: 1 }).limit(1); db.a.aggregate([{ $group: { _id: 1 } }]); db.a.getIndexes(); db.a.findOne()';
    assert.deepEqual(documentShellWritesIn(reads), []);
  });
});

describe('clientVocabulariesIn', () => {
  it('names the vocabulary of each team client the code loads, by its module or a path under it', () => {
    const rules: ClientRules = { nodeClients: [...DOCUMENT.nodeClients, ...KEY_VALUE.nodeClients], clientReceivers: [] };
    assert.deepEqual(clientVocabulariesIn("const s = require('docstore'); import k from 'kvstore/promise'", rules), ['document', 'key-value']);
    assert.deepEqual(clientVocabulariesIn("const m = await import('docstore/lib/x'); import 'kvstore'", rules), ['document', 'key-value']);
  });

  it('names none for a module whose name only starts like a client, nor for code that loads none', () => {
    assert.deepEqual(clientVocabulariesIn("import { x } from 'docstore-memory-server'; require('fs')", DOCUMENT), []);
    assert.deepEqual(clientVocabulariesIn("import s from 'docstore'", NONE), []);
  });
});

describe('clientWritesIn', () => {
  it('names every write method of a document client', () => {
    for (const method of CLIENT_WRITE_METHODS) {
      assert.deepEqual(clientWritesIn(`import s from 'docstore'; await c.${method}({})`, DOCUMENT), [method], method);
    }
  });

  it("reads Object.create as no model's create", () => {
    assert.deepEqual(clientWritesIn("import s from 'docstore'; const o = Object.create(null)", DOCUMENT), []);
  });

  it('counts a name other objects share on none of their receivers, nor on a call with no named receiver', () => {
    const code = [
      "import Kv from 'kvstore'",
      "params.append('a', '1')",
      'fs.copy(a, b)',
      'sandbox.eval(s)',
      'fs.move(a, b)',
      'backup.restore()',
      'fs.unlink(p)',
      'fs.rename(a, b)',
      'map.set(k, 1)',
      'new Map().set(k, 1)',
    ].join('; ');
    assert.deepEqual(clientWritesIn(code, KEY_VALUE), []);
  });

  it('names a write called on a chained call, which has no named receiver', () => {
    assert.deepEqual(clientWritesIn("import Kv from 'kvstore'; await kv.multi().del(k).exec()", KEY_VALUE), ['del']);
  });

  it("matches a team's receiver word in any case", () => {
    assert.deepEqual(clientWritesIn("import Kv from 'kvstore'; await cache.set(k, 1)", { ...KEY_VALUE, clientReceivers: ['Cache'] }), ['set']);
  });

  it('names no write in code that loads no team client, whatever its calls', () => {
    assert.deepEqual(clientWritesIn("const fs = require('fs'); rows.deleteMany()", DOCUMENT), []);
    assert.deepEqual(clientWritesIn("import { x } from 'docstore-memory-server'; await c.deleteMany({})", DOCUMENT), []);
    assert.deepEqual(clientWritesIn("const s = require('docstore'); await c.deleteMany({}); await client.del(k)", NONE), []);
  });

  it('names the document writes of code that loads a document client', () => {
    assert.deepEqual(clientWritesIn("const { Client } = require('docstore'); await db.collection('a').deleteMany({}); await c.find().toArray()", DOCUMENT), ['deleteMany']);
    assert.deepEqual(clientWritesIn("import store from 'docstore'; await Model.create({}); Object.create(null); await doc.save()", DOCUMENT), ['save', 'create']);
    assert.deepEqual(clientWritesIn("const m = await import('docstore'); await c.aggregate([{ $merge: 'b' }]).toArray()", DOCUMENT), ['$merge']);
  });

  it('reads a document vocabulary only for a document client, and a key-value one only for a key-value client', () => {
    assert.deepEqual(clientWritesIn("import k from 'kvstore'; await c.deleteMany({}); await kv.hset(k, f, v)", KEY_VALUE), ['hset']);
    assert.deepEqual(clientWritesIn("import s from 'docstore'; await c.deleteMany({}); await kv.hset(k, f, v)", DOCUMENT), ['deleteMany']);
  });

  it("names a key-value client's writes, and a name other objects share only on a receiver named like a client", () => {
    const code = "import Kv from 'kvstore'; await this.kv.del(k); await kv.set(k, 1); map.set(k, 1); fs.unlink(p); await cacheClient.unlink(k); await client.json.set(k, '$', {})";
    assert.deepEqual(clientWritesIn(code, KEY_VALUE), ['del', 'unlink', 'json.set']);
    assert.deepEqual(clientWritesIn("const { createClient } = require('kvstore'); await client.hSet(k, f, v); await client.flushAll(); await client.get(k)", KEY_VALUE), ['hSet', 'flushAll']);
  });

  it("counts a shared name on a receiver holding a team's word, in any case", () => {
    const code = "import Kv from 'kvstore'; await this.CacheConn.set(k, 1); await store.rename(a, b); map.set(k, 1)";
    assert.deepEqual(clientWritesIn(code, { ...KEY_VALUE, clientReceivers: ['cache'] }), ['set']);
    assert.deepEqual(clientWritesIn(code, KEY_VALUE), []);
  });

  it('names none for code that only reads through a client', () => {
    assert.deepEqual(clientWritesIn("import Kv from 'kvstore'; await client.get(k); await client.scan(0); await client.ttl(k); await client.xlen(s)", KEY_VALUE), []);
  });

  it('reads a receiver that starts with a $ whole', () => {
    assert.deepEqual(clientWritesIn("import Kv from 'kvstore'; await $client.set(k, 1); a.b$.rename(x, y)", KEY_VALUE), ['set']);
  });

  it('reads past a 64 KiB run of name characters with $ in it, which calls nothing, within two seconds', () => {
    const code = "import Kv from 'kvstore'; " + 'a$'.repeat(32768) + '; await client.del(k)';
    const started = performance.now();
    assert.deepEqual(clientWritesIn(code, KEY_VALUE), ['del']);
    assert.ok(performance.now() - started < 2000, `took ${Math.round(performance.now() - started)} ms`);
  });
});

describe('keyValueCommandWritesIn', () => {
  it('names the write commands of a command stream, one a line, upper case', () => {
    assert.deepEqual(keyValueCommandWritesIn('GET a\ndel b\r\n  FLUSHDB\nscan 0\nDEL c'), ['DEL', 'FLUSHDB']);
    assert.deepEqual(keyValueCommandWritesIn('GET a\nTTL a\nXLEN s'), []);
  });

  it('names every key-value write command', () => {
    for (const command of KEY_VALUE_WRITE_COMMANDS) {
      assert.deepEqual(keyValueCommandWritesIn(`${command} k`), [command], command);
    }
  });
});

describe('luaWritesIn', () => {
  it("names the writes a Lua script makes through its host's call or pcall", () => {
    assert.deepEqual(luaWritesIn("kv.call('GET', KEYS[1]); kv.pcall(\"del\", KEYS[1])"), ['DEL']);
    assert.deepEqual(luaWritesIn("return kv.call('GET', KEYS[1])"), []);
  });

  it('names a dotted command', () => {
    assert.deepEqual(luaWritesIn("kv.call('JSON.SET', KEYS[1], '$', ARGV[1])"), ['JSON.SET']);
  });
});

describe('sqlWritesIn', () => {
  const CLIENTS = ['psql', 'mysql', 'sqlite'] as const;

  /** The writes of one text alone. */
  const sqlWritesIn = (sql: string, client: SqlClient): string[] => sqlWritesOfRun([sql], client);

  it('names every writing statement, for each client', () => {
    for (const client of CLIENTS) {
      for (const [keyword, statement] of SQL_WRITE_STATEMENTS) {
        assert.deepEqual(sqlWritesIn(statement, client), [keyword], `${client}: ${keyword}`);
      }
    }
  });

  it('names the writing statements, upper case, and none for a read', () => {
    for (const client of CLIENTS) {
      assert.deepEqual(sqlWritesIn('delete from t where a = 1; DROP TABLE u; insert into v values (1)', client), ['DELETE', 'DROP', 'INSERT']);
      assert.deepEqual(sqlWritesIn('REPLACE INTO t VALUES (1); MERGE INTO u USING v ON (1=1)', client), ['REPLACE', 'MERGE']);
      assert.deepEqual(sqlWritesIn("SELECT replace(name, 'a', 'b'), created_at, updated FROM t ORDER BY updated_at", client), []);
    }
  });

  it('names no write for a write word only in a comment (#2536)', () => {
    const report = [
      '-- report after a cut listing create',
      'BEGIN READ ONLY;',
      '/* an insert we never made,\n   nor a delete */',
      "SELECT count(*) AS creates FROM listing_intent WHERE note <> ''; -- no update here",
      'ROLLBACK;',
    ].join('\n');
    assert.deepEqual(sqlWritesIn(report, 'psql'), []);
    for (const client of CLIENTS) {
      assert.deepEqual(sqlWritesIn("SELECT 1; -- a create\n/* a drop */ SELECT 'x';", client), [], client);
    }
  });

  it('counts the text of a psql print command, since psql can send its output on to something that runs it (#2536)', () => {
    for (const client of CLIENTS) {
      assert.deepEqual(sqlWritesIn('\\echo x; DROP TABLE t', client), ['DROP'], client);
    }
    assert.deepEqual(sqlWritesIn("\\o | psql other\n\\qecho 'DROP TABLE t'", 'psql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('\\echo create done\n\\warn update pending', 'psql'), ['CREATE', 'UPDATE']);
  });

  it('still names a write that runs: in a string a later \\gexec runs, a dollar-quoted body, a quoted name (#2536)', () => {
    assert.deepEqual(sqlWritesIn("SELECT 'DROP TABLE x' \\gexec", 'psql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('DO $$ BEGIN UPDATE t SET a = 1; END $$', 'psql'), ['UPDATE']);
    assert.deepEqual(sqlWritesIn('DO $body$ -- a comment in a body is still the body\nBEGIN DELETE FROM t; END $body$', 'psql'), ['DELETE']);
    for (const client of CLIENTS) {
      assert.deepEqual(sqlWritesIn('SELECT 1 AS "-- x"; DROP TABLE y', client), ['DROP'], client);
    }
    assert.deepEqual(sqlWritesIn('SELECT 1 AS `-- x`; DROP TABLE y', 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT 1 AS [-- x]; DROP TABLE y', 'sqlite'), ['DROP']);
  });

  it('keeps the block comments MySQL and MariaDB run, for mysql alone (#2536)', () => {
    for (const [sql, keyword] of [
      ['/*! DROP TABLE x */', 'DROP'],
      ['/*!50000 TRUNCATE t */', 'TRUNCATE'],
      ['/*M! DROP TABLE x */', 'DROP'],
      ['/*M!100100 DELETE FROM t */', 'DELETE'],
      ['SELECT /*+ SET_VAR(x = 1) */ 1; -- drop', 'DROP'],
    ] as const) {
      assert.deepEqual(sqlWritesIn(sql, 'mysql'), [keyword], sql);
      assert.deepEqual(sqlWritesIn(sql, 'psql'), [], sql);
      assert.deepEqual(sqlWritesIn(sql, 'sqlite'), [], sql);
    }
    // Read as run text, the quote in it would open a string that hides the comment's end.
    for (const client of ['psql', 'sqlite'] as const) {
      assert.deepEqual(sqlWritesIn("/*! ' */ SELECT 1; -- ' */\nDROP TABLE t; -- '", client), ['DROP'], client);
      assert.deepEqual(sqlWritesIn("/*! ' */ -- '\nDROP TABLE t", client), ['DROP'], client);
    }
  });

  it('names a write after a client command whose text holds a comment opener (#2536)', () => {
    for (const sql of [
      '\\echo /*\nDROP TABLE t',
      '\\qecho it is -- /*\nDROP TABLE t',
      '\\d /*\nDROP TABLE t',
      '\\pset title /*\nDROP TABLE t; -- */',
      // A slash argument's own escape is no line break: the argument runs to the end of the written line.
      "\\echo 'a\\nb /*'\nDROP TABLE t",
      "\\echo 'it\\'s /*'\nDROP TABLE t",
      // A carriage return ends no print command.
      '\\echo x\r/*\nDROP TABLE t',
      'COPY t FROM stdin;\n/*\n\\.\nDROP TABLE u',
    ]) {
      assert.deepEqual(sqlWritesIn(sql, 'psql'), ['DROP'], sql);
    }
    for (const sql of ['.print /*\nDROP TABLE t', 'SELECT 1;\n.print /*\nDROP TABLE t', "# it's\nDROP TABLE t -- '", '#/*\nDROP TABLE t']) {
      assert.deepEqual(sqlWritesIn(sql, 'sqlite'), ['DROP'], sql);
    }
    for (const sql of [
      '\\! echo /*\nDROP TABLE t',
      'system echo /*\nDROP TABLE t',
      'source a/*.sql\nDROP TABLE t',
      '\\. a/*.sql\nDROP TABLE t',
      '  TEE /tmp/*\nDROP TABLE t',
      'use db/*\nDROP TABLE t',
      'delimiter /*\nSELECT 1 /*\nDROP TABLE t /*',
      '? /*\nDROP TABLE t',
    ]) {
      assert.deepEqual(sqlWritesIn(sql, 'mysql'), ['DROP'], sql);
    }
  });

  it('reads the texts of one run together: once one is matched whole, all are (#2536)', () => {
    const note = 'SELECT 1; -- a drop';
    assert.deepEqual(sqlWritesOfRun([note, note], 'psql'), []);
    assert.deepEqual(sqlWritesOfRun([note, '\\encoding sjis'], 'psql'), ['DROP']);
    assert.deepEqual(sqlWritesOfRun(['SET NAMES gbk', note], 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesOfRun(['.echo on', note], 'sqlite'), ['DROP']);
  });

  it("finds where MySQL's and MariaDB's clients open a comment in a run of dashes (#2536)", () => {
    for (const dashes of ['---', '----', '-----']) {
      assert.deepEqual(sqlWritesIn(`SELECT 2 ${dashes} it's\n 1; SELECT 'a -- '; DROP TABLE t`, 'mysql'), ['DROP'], dashes);
    }
    assert.deepEqual(sqlWritesIn("--it's a header\nSELECT 'a -- '; DROP TABLE t", 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('--\n-- a drop\n--\nSELECT 1 --- a drop\n', 'mysql'), []);
  });

  it('still skips a comment beside a client command it can follow (#2536)', () => {
    assert.deepEqual(sqlWritesIn("\\echo '== a count'\nSELECT 1; -- a create\n", 'psql'), []);
    assert.deepEqual(sqlWritesIn('use app;\nSELECT 1 -- a create\n\\G\nSELECT 2 -- a drop\n', 'mysql'), []);
  });

  it('matches whole a psql text that uses or sets a variable, since its value may open a quote or a comment (#2536)', () => {
    for (const sql of [
      "\\set q ''''\nSELECT :q /* '; DROP TABLE t; -- */",
      "SELECT :q /* '; DROP TABLE t; -- */",
      "SELECT :'q' -- DROP TABLE t",
      'SELECT :"q" -- DROP TABLE t',
      'SELECT :{?q} -- DROP TABLE t',
      'SELECT 1 AS q \\gset\n-- DROP TABLE t',
      '\\echo :q\n-- DROP TABLE t',
    ]) {
      assert.deepEqual(sqlWritesIn(sql, 'psql'), ['DROP'], sql);
    }
    assert.deepEqual(sqlWritesIn("SELECT '1'::int, a[1 : 2], '10:30' -- a drop", 'psql'), []);
  });

  it("reads MySQL's # as a comment, so a /* in it opens nothing (#2536)", () => {
    assert.deepEqual(sqlWritesIn('# /*\nDROP TABLE t', 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesIn("SELECT 1 # it's\n; DROP TABLE t -- '", 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT 1 # a drop\n', 'mysql'), []);
    assert.deepEqual(sqlWritesIn("SELECT a # 'x -- ', 'DROP TABLE t' \\g", 'psql'), ['DROP']);
  });

  it('opens a dollar quote after a number or a parameter, and after no name (#2536)', () => {
    for (const sql of [
      'SELECT 1$$ /* $$; DROP TABLE t',
      'SELECT $1$$ -- $$; DROP TABLE t',
      'SELECT 1$a$ -- $a$; DROP TABLE t',
      // Servers of different versions part these differently, so the text is matched whole.
      'SELECT 1a$$ /* $$; DROP TABLE t',
      'SELECT 0x1F$$ -- $$; DROP TABLE t',
      "SELECT 1E'\\' -- '; DROP TABLE t",
    ]) {
      assert.deepEqual(sqlWritesIn(sql, 'psql'), ['DROP'], sql);
    }
    assert.deepEqual(sqlWritesIn('SELECT \u00e9$$ -- $$; DROP TABLE t', 'psql'), [], 'a non-ASCII letter starts a name');
    assert.deepEqual(sqlWritesIn('SELECT $$ -- $$; DROP TABLE t', 'mysql'), ['DROP'], 'a newer MySQL reads dollar quotes');
  });

  it('names a write after a quote that only one of a client and its server reads its own way (#2536)', () => {
    // A quoted name takes no backslash escape on PostgreSQL, whatever its strings take.
    assert.deepEqual(sqlWritesIn('SELECT 1 AS "a\\"; DROP TABLE t -- "', 'psql'), ['DROP']);
    // An escape string goes on past a line break.
    assert.deepEqual(sqlWritesIn("SELECT E'a'\n'\\' -- ', 'DROP TABLE t'", 'psql'), ['DROP']);
    assert.deepEqual(sqlWritesIn("SELECT b'\\' -- ', 'DROP TABLE t'", 'psql'), ['DROP']);
    // SQLite's bracketed name ends at the first ].
    assert.deepEqual(sqlWritesIn("SELECT [a]] ' -- ', 'DROP TABLE t'", 'sqlite'), ['DROP']);
    assert.deepEqual(sqlWritesIn("SELECT $a(') -- '), 'DROP TABLE t'", 'sqlite'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT "a\\" -- ", "DROP TABLE t"', 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT `a\\` -- `, `DROP TABLE t`', 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT 1 --\u0001 DROP TABLE t', 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT 1 --\u00a0 DROP TABLE t', 'mysql'), ['DROP'], 'no ASCII blank');
  });

  it('matches whole a text whose settings or bytes change how its strings end (#2536)', () => {
    const note = 'SELECT 1; -- a drop';
    for (const start of ['SET standard_conforming_strings = off;\n', "SET client_encoding = 'sjis';\n", '\0', '\ufffd']) {
      assert.deepEqual(sqlWritesIn(start + note, 'psql'), ['DROP'], start);
    }
    for (const start of ["SET sql_mode = 'NO_BACKSLASH_ESCAPES';\n", 'SET NAMES gbk;\n', 'SET character_set_client = gbk;\n', '\0', '\ufffd']) {
      assert.deepEqual(sqlWritesIn(start + note, 'mysql'), ['DROP'], start);
    }
    for (const client of CLIENTS) {
      assert.deepEqual(sqlWritesIn('\ufeff' + note, client), [], `${client}: a byte order mark`);
    }
    assert.deepEqual(sqlWritesIn("\ufeffE'\\' -- ', 'DROP TABLE t'", 'psql'), ['DROP']);
  });

  it('matches whole a psql or mysql text with a non-ASCII character right before a \\, or a mysql backtick (#2536)', () => {
    // A client character set such as GBK, set outside the line, reads the last byte of \u4e2d and the \ or ` after it as one
    // character: the string or name then ends elsewhere, and the write after the comment opener runs.
    assert.deepEqual(sqlWritesIn("SELECT E'\u4e2d\\'x' /* '; DROP TABLE t; -- */", 'psql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT `\u4e2d` /* `; DROP TABLE t; -- */', 'mysql'), ['DROP']);
    // SQLite reads only UTF-8 or UTF-16, and a comment's non-ASCII text elsewhere changes nothing.
    assert.deepEqual(sqlWritesIn('SELECT `\u4e2d` /* `; DROP TABLE t; -- */', 'sqlite'), []);
    for (const client of CLIENTS) {
      assert.deepEqual(sqlWritesIn('SELECT 1; -- \u4e2d\u6587 a drop', client), [], client);
    }
  });

  it("reads MySQL's -- as a comment only before a blank or a control character (#2536)", () => {
    assert.deepEqual(sqlWritesIn('SELECT 1--1; DROP TABLE t', 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT 1 -- a drop\nSELECT 2 --\tan alter\nSELECT 3 --', 'mysql'), []);
  });

  it('ends a -- comment at a carriage return as at a newline (#2536)', () => {
    for (const client of CLIENTS) {
      assert.deepEqual(sqlWritesIn('SELECT 1 -- x\rDROP TABLE t', client), ['DROP'], client);
    }
  });

  it('does not take a comment marker inside a string as a comment, however the server reads backslashes (#2536)', () => {
    assert.deepEqual(sqlWritesIn("SELECT '-- x', 'DROP TABLE y' \\gexec", 'psql'), ['DROP']);
    assert.deepEqual(sqlWritesIn("SELECT '/* x', 'DELETE FROM y', '*/' \\gexec", 'psql'), ['DELETE']);
    // Read with standard strings, the first string is `a\` and the second runs; read with backslash escapes, it is one string.
    assert.deepEqual(sqlWritesIn("SELECT 'a\\' -- ', 'DROP TABLE x' \\gexec", 'psql'), ['DROP']);
    assert.deepEqual(sqlWritesIn("SELECT 'a\\' 'x -- DROP TABLE t' \\gexec", 'psql'), ['DROP']);
    assert.deepEqual(sqlWritesIn("SELECT E'it\\'s -- ', 'ALTER TABLE t' \\gexec", 'psql'), ['ALTER']);
    assert.deepEqual(sqlWritesIn("SELECT 'a\\' -- '; DROP TABLE x", 'mysql'), ['DROP'], 'MySQL with backslash escapes, its default');
    assert.deepEqual(sqlWritesIn("SELECT 'a\\' -- '; DROP TABLE x", 'sqlite'), []);
  });

  it('nests block comments only for psql (#2536)', () => {
    assert.deepEqual(sqlWritesIn('/* a /* b */ DROP TABLE x; */', 'psql'), []);
    assert.deepEqual(sqlWritesIn('/* a /* b */ DROP TABLE x; /* c */', 'mysql'), ['DROP']);
    assert.deepEqual(sqlWritesIn('/* a /* b */ DROP TABLE x; /* c */', 'sqlite'), ['DROP']);
  });

  it('reads dollar quotes only for psql, so another client reads a -- after a $$ as a comment opener in its own text (#2536)', () => {
    assert.deepEqual(sqlWritesIn("SELECT $$, '$$ -- ', 'x'; DROP TABLE t", 'sqlite'), ['DROP']);
    assert.deepEqual(sqlWritesIn("SELECT $$, '$$ -- ', 'x'; DROP TABLE t", 'mysql'), ['DROP']);
  });

  it('reads a 256 KiB run of one character or quote within two seconds, for each client (#2536)', () => {
    for (const client of CLIENTS) {
      for (const run of ['a', '1', '$', '$a', "'", '"', '/*', '-', ':', "E'' ", '\n', '\\g', '[', ' ', '\t', 'use a ', '--', '---']) {
        const started = performance.now();
        sqlWritesIn(run.repeat(Math.ceil((256 * 1024) / run.length)), client);
        sqlWritesIn(`use a${run.repeat(Math.ceil((256 * 1024) / run.length))}x`, client);
        assert.ok(performance.now() - started < 2000, `${client} ${JSON.stringify(run)}: ${Math.round(performance.now() - started)} ms`);
      }
    }
  });

  it('reads a dollar sign inside a name or a parameter as no dollar quote (#2536)', () => {
    assert.deepEqual(sqlWritesIn('SELECT a$b$ FROM t; -- create\n', 'psql'), []);
    assert.deepEqual(sqlWritesIn('SELECT $1 -- drop\n, $2$x', 'psql'), []);
    assert.deepEqual(sqlWritesIn('SELECT a$b$c -- x\nDROP TABLE t', 'psql'), ['DROP']);
  });

  it('reads a 4 MiB file of print lines, comments and dollar signs within two seconds (#2536)', () => {
    const line = "\\echo '== a count' -- and a comment\n/* drop */ SELECT $1, a$b, $$x$$;\n";
    const big = line.repeat(Math.ceil((4 * 1024 * 1024) / line.length));
    const started = performance.now();
    assert.deepEqual(sqlWritesIn(big, 'psql'), []);
    assert.ok(performance.now() - started < 2000, `took ${Math.round(performance.now() - started)} ms`);
  });

  it('reads an unclosed comment or string to the end, a write after an unclosed string still counting (#2536)', () => {
    for (const client of CLIENTS) {
      assert.deepEqual(sqlWritesIn('SELECT 1 /* create', client), [], client);
      assert.deepEqual(sqlWritesIn("SELECT 'x -- drop", client), ['DROP'], client);
    }
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clientVocabulariesIn,
  clientWritesIn,
  documentShellWritesIn,
  keyValueCommandWritesIn,
  luaWritesIn,
  sqlWritesIn,
  type ClientRules,
} from './verbs.ts';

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
  it('names every writing statement', () => {
    for (const [keyword, statement] of SQL_WRITE_STATEMENTS) {
      assert.deepEqual(sqlWritesIn(statement), [keyword], keyword);
    }
  });

  it('names the writing statements, upper case, and none for a read', () => {
    assert.deepEqual(sqlWritesIn('delete from t where a = 1; DROP TABLE u; insert into v values (1)'), ['DELETE', 'DROP', 'INSERT']);
    assert.deepEqual(sqlWritesIn('REPLACE INTO t VALUES (1); MERGE INTO u USING v ON (1=1)'), ['REPLACE', 'MERGE']);
    assert.deepEqual(sqlWritesIn("SELECT replace(name, 'a', 'b'), created_at, updated FROM t ORDER BY updated_at"), []);
  });

  // #2536: the guard reads prose as SQL unless comments and psql's echo text are skipped first.
  it('names no write for one that only appears in a comment or an echo line', () => {
    assert.deepEqual(sqlWritesIn('-- report after a cut listing create\nSELECT 1;'), []);
    assert.deepEqual(sqlWritesIn('/* DROP TABLE x */ SELECT 1;'), []);
    assert.deepEqual(sqlWritesIn('\\echo == 1 create issued, not confirmed\nSELECT 1;'), []);
    assert.deepEqual(sqlWritesIn('\\qecho DROP TABLE x\n'), []);
    assert.deepEqual(sqlWritesIn('\\warn truncate later\n'), []);
  });

  it('keeps reading what the server really runs', () => {
    // A line holding a quote is never proven prose, so the write inside the literal is still named.
    assert.deepEqual(sqlWritesIn("SELECT 'DROP TABLE x' \\gexec"), ['DROP']);
    assert.deepEqual(sqlWritesIn('DO $$ BEGIN UPDATE t SET a = 1; END $$'), ['UPDATE']);
    assert.deepEqual(sqlWritesIn('\\echo hi \\\\ DROP TABLE x'), ['DROP']);
    assert.deepEqual(sqlWritesIn('/*! DROP TABLE x */'), ['DROP']);
    assert.deepEqual(sqlWritesIn("SELECT '-- x', 'DROP TABLE y' \\gexec"), ['DROP']);
  });

  // #2536: an echo line ends with its line, so the statement under it is still read.
  it('ends an echo line at its newline, so a write on the next line is still named', () => {
    assert.deepEqual(sqlWritesIn('\\echo 1 create issued\nDROP TABLE x'), ['DROP']);
    assert.deepEqual(sqlWritesIn('\\qecho done\nUPDATE t SET a = 1'), ['UPDATE']);
    assert.deepEqual(sqlWritesIn('\\warn later\nDELETE FROM t'), ['DELETE']);
    assert.deepEqual(sqlWritesIn('\\echo one\n\\echo two\nCREATE TABLE t (a int)'), ['CREATE']);
    assert.deepEqual(sqlWritesIn('\\echo no newline at all'), []);
  });

  // #2536: MySQL starts a `--` comment only when a space or control character follows it, so `1--1` is arithmetic there
  // and a write after it runs; by the rule above, a span is skipped only where every reading agrees.
  it('reads a -- with no space after it as arithmetic, because MySQL does', () => {
    assert.deepEqual(sqlWritesIn('SELECT 1--1; DROP TABLE x'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT 5-3--2'), []);
    assert.deepEqual(sqlWritesIn('-- DROP TABLE x\nSELECT 1'), []);
    // A tab before `--` is not proven prose under every dialect, so the line stays read: conservative, not a miss.
    assert.deepEqual(sqlWritesIn('SELECT 1;\t-- DELETE FROM t'), ['DELETE']);
    assert.deepEqual(sqlWritesIn('SELECT 1-- a comment MySQL also reads\nDROP TABLE x'), ['DROP']);
  });

  it('reads a dollar-quote tag that holds digits whole, as PostgreSQL allows', () => {
    assert.deepEqual(sqlWritesIn('DO $tag1$ BEGIN UPDATE t SET a = 1; END $tag1$'), ['UPDATE']);
    // The body stays as it is, so a write inside it names even where it reads like a comment: a tag left unrecognized
    // would end the body early and lose it.
    assert.deepEqual(sqlWritesIn('DO $a1b2$ SELECT 1; -- DROP TABLE x\n$a1b2$'), ['DROP']);
    // `$1$` is not a dollar quote, and a line holding a `$` is not proven prose, so the write on it stays named.
    assert.deepEqual(sqlWritesIn('DO $1$ SELECT 1; -- DROP TABLE x\n$1$'), ['DROP']);
  });

  // The rule a reading is held to: a span is blanked only where every server agrees it never runs. Six spans that some
  // server executes were blanked, so a write after each one went unnamed.
  it('reads a MariaDB executable comment, so a write after it names', () => {
    assert.deepEqual(sqlWritesIn('/*M!100100 DROP TABLE x */ SELECT 1'), ['DROP']);
    assert.deepEqual(sqlWritesIn('/*M! DROP TABLE x */'), ['DROP']);
    assert.deepEqual(sqlWritesIn('/* plain prose */ SELECT 1'), []);
  });

  it('reads a double-quoted string whose closing quote is escaped, as MySQL reads it', () => {
    assert.deepEqual(sqlWritesIn('SELECT "a\\" -- DROP TABLE x'), ['DROP']);
  });

  it('reads a backtick identifier whole, so a `--` inside it starts nothing', () => {
    // Blanked from `a` to end of line as a comment, the write after it went unnamed.
    assert.deepEqual(sqlWritesIn('SELECT `a` FROM t; DROP TABLE x'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT `a; DROP TABLE x'), ['DROP']);
  });

  it('reads a bracket identifier whole, so a `--` inside it starts nothing', () => {
    // The `[` branch does not exist before this change, so it blanked from `a]` to end of line and lost the write.
    assert.deepEqual(sqlWritesIn('SELECT [a] FROM t; DROP TABLE x'), ['DROP']);
    // An unclosed `[` is not blanked, so a write after it still names.
    assert.deepEqual(sqlWritesIn('SELECT [a; DROP TABLE x'), ['DROP']);
  });

  it('opens a dollar quote only where an identifier cannot go on', () => {
    // `a$b$` is an identifier and `$c` follows it, so no quote opens there and the `--` after it is a real comment:
    // read as a quote, it would end the quote early and take the comment's text as body.
    // The guard no longer models dollar quotes, so the `--` after one is not trusted as prose; the line stays read and
    // the write in it is named. That is the conservative direction the guard review asked for.
    assert.deepEqual(sqlWritesIn('SELECT a$b$c; -- DROP TABLE x'), ['DROP']);
    assert.deepEqual(sqlWritesIn('SELECT 1$x$y; -- DELETE FROM t'), ['DELETE']);
    // A tag after `;`, where no identifier can go on, still opens: its body is read, and its text names.
    assert.deepEqual(sqlWritesIn('DO $$ UPDATE t SET a = 1; $$'), ['UPDATE']);
  });

  it('leaves an echo line read when it holds a backquoted shell command', () => {
    assert.deepEqual(sqlWritesIn('\\echo `date` DROP TABLE x'), ['DROP']);
    assert.deepEqual(sqlWritesIn('\\echo no command here'), []);
  });

  // The guard review's N1-N4 and the security review's S14-S15: each is a write some server runs, and each is named
  // on main. A reading that blanks the line loses it.
  it('names the write in each span a server still runs (guard N1-N4, security S14-S15)', () => {
    for (const sql of [
      "SELECT ARRAY[']', ' -- ']; DROP TABLE x",
      "SELECT 1 ` ' ` -- ' ; DROP TABLE x",
      "SELECT 1 [ ' ] -- ' ; DROP TABLE x",
      `SELECT "\\" , E'\\' -- ' , ' -- " -- ' ; DROP TABLE x`,
      "SELECT /*! ' */ ' -- ' ; DROP TABLE x",
      'SELECT 1; \\echo ;  DROP TABLE x',
    ]) {
      assert.ok(sqlWritesIn(sql).includes('DROP'), sql);
    }
  });
});

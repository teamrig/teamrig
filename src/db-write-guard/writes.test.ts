import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { dbWritesOf, describeDbWrite, type DbWriteContext, type DbWriteRules } from './writes.ts';

const APP = resolve('/', 'work', 'app');
const URI = 'docs://127.0.0.1:9000/app';
const DOC_FIX = "const { Client } = require('docstore');\nawait client.db().collection('rows').deleteMany({ stale: true });\n";
const DOC_READ = "const { Client } = require('docstore');\nconsole.log(await client.db().collection('rows').countDocuments());\n";

/** A team that adds a document shell, a key-value client and their Node clients to the built-in SQL clients. */
const RULES: DbWriteRules = {
  entrypoints: [],
  programs: [
    { name: 'docsh', reads: 'document-shell' },
    { name: 'kvcli', reads: 'key-value-cli' },
  ],
  nodeClients: [
    { module: 'docstore', vocabulary: 'document' },
    { module: 'kvstore', vocabulary: 'key-value' },
  ],
  clientReceivers: [],
};

const NO_RULES: DbWriteRules = { entrypoints: [], programs: [], nodeClients: [], clientReceivers: [] };

function context(files: Readonly<Record<string, string>> = {}, rules: Partial<DbWriteRules> = {}): DbWriteContext {
  return { cwd: APP, home: resolve('/', 'u'), dialect: 'bash', files: new MemoryFiles(files), rules: { ...RULES, ...rules } };
}

/** Each write the line makes, as the guard words it. */
async function writes(command: string, ctx: DbWriteContext = context()): Promise<string[]> {
  return (await dbWritesOf(command, ctx)).map(describeDbWrite);
}

describe('dbWritesOf', () => {
  it('finds the SQL writes of the built-in clients with no team rules, and nothing a team has not named', async () => {
    const ctx = context({ [join(APP, 'fix.cjs')]: DOC_FIX }, NO_RULES);
    assert.deepEqual(await writes('psql -c "DELETE FROM rows"; sqlite3 app.db "DROP TABLE rows"', ctx), ['psql runs DELETE', 'sqlite3 runs DROP']);
    assert.deepEqual(await writes('docsh --eval "db.orders.deleteMany({})"; kvcli FLUSHALL; node fix.cjs', ctx), []);
  });

  it("reads a named file's first MiB only, and never a file on a network share", async () => {
    const padding = `-- ${'x'.repeat(1024 * 1024)}\n`;
    const ctx = context({ [join(APP, 'head.sql')]: `DELETE FROM rows;\n${padding}`, [join(APP, 'tail.sql')]: `${padding}DROP TABLE rows;\n` });
    assert.deepEqual(await writes('psql -f head.sql; psql -f tail.sql', ctx), ['psql runs DELETE']);
    // A drive in the folder reads the line by Windows rules on every host, where two leading separators name a share.
    const share = { ...context({ '//host/share/fix.sql': 'DELETE FROM rows;\n' }), cwd: 'C:\\work\\app' };
    assert.deepEqual(await writes("psql -f '//host/share/fix.sql'; psql app < '\\\\host\\share\\fix.sql'", share), []);
  });

  it('finds no write in a file it cannot read, and the rest of the line its own', async () => {
    const files = new FaultyFiles(new MemoryFiles({ [join(APP, 'locked.sql')]: 'DROP TABLE rows;\n' }));
    files.fail('readHead', join(APP, 'locked.sql'), systemError('EACCES'));
    assert.deepEqual(await writes("psql -c 'DELETE FROM rows' -f locked.sql", { ...context(), files }), ['psql runs DELETE']);
  });

  it("reads a team's program before a built-in of the same name, by the name a line runs", async () => {
    const ctx = context({}, { programs: [{ name: 'psql', reads: 'sql-execute' }, { name: 'Docsh.EXE', reads: 'document-shell' }] });
    // Each line alone: joined, a reader trying the built-in first would find the -c write and miss the -e one, the same count.
    assert.deepEqual(await writes("psql -c 'DROP TABLE rows'", ctx), []);
    assert.deepEqual(await writes("psql -e 'DROP TABLE rows'", ctx), ['psql runs DROP']);
    assert.deepEqual(await writes('docsh --eval "db.a.drop()"', ctx), ['docsh runs drop']);
  });

  it('matches a psql run that echoes its input whole, since what reads its output may run its comments (#2536)', async () => {
    const note = "'SELECT 1; -- DROP TABLE t'";
    assert.deepEqual(await writes(`psql -c ${note} | psql other`), []);
    const echoes = ['-a', '-e', '-b', '-Xa', '-qeX', '--echo-all', '--echo-queries', '--echo-errors', '--echo-q', '-v ECHO=all', '-vECHO=queries', '--set=ECHO=all', '--variable ECHO=errors'];
    for (const echo of echoes) {
      assert.deepEqual(await writes(`psql ${echo} -c ${note} | psql other`), ['psql runs DROP'], echo);
    }
    assert.deepEqual(await writes(`psql -c '\\set ECHO all' -c ${note} > out.sql`), ['psql runs DROP']);
    // A value is no flag: `-U ae` names a user, `-dae` a database.
    assert.deepEqual(await writes(`psql -U ae -dae -c ${note}`), []);
  });

  it("matches a team's SQL program whole, comments included, since its shape names no server", async () => {
    const ctx = context({}, { programs: [{ name: 'duck', reads: 'sql-database-file' }, { name: 'pgx', reads: 'sql-execute' }] });
    // A dollar quote hides the `--` from PostgreSQL-like servers, so the DROP runs there.
    assert.deepEqual(await writes(`duck app.db 'SELECT $$ -- $$; DROP TABLE t'`, ctx), ['duck runs DROP']);
    assert.deepEqual(await writes(`pgx -e 'SELECT $$ -- $$; DROP TABLE t'`, ctx), ['pgx runs DROP']);
    assert.deepEqual(await writes(`duck app.db "SELECT E'\\' -- '; DROP TABLE t"`, ctx), ['duck runs DROP']);
    assert.deepEqual(await writes(`pgx -e "SELECT q'[it''s -- ]'; DROP TABLE t"`, ctx), ['pgx runs DROP']);
    assert.deepEqual(await writes(`pgx -e 'SELECT 1 -- DROP TABLE t'`, ctx), ['pgx runs DROP']);
    // The built-in clients read it by their own servers, where it is a comment.
    assert.deepEqual(await writes("sqlite3 app.db 'SELECT 1 -- DROP TABLE t'; mysql -e 'SELECT 1 -- DROP TABLE t'", ctx), []);
  });

  it('skips the comments of SQL only where the line shows, letter for letter, what the client reads (#2536)', async () => {
    const ctx = context({ [join(APP, 'a.sql')]: 'SELECT 1 -- DROP TABLE t\n', [join(APP, 'b.sql')]: 'SELECT 2 -- no change\n' });
    for (const line of [
      'psql -f a.sql',
      'psql < a.sql',
      'cd sub && psql < ../a.sql; ls',
      'cd sub && psql -f ../a.sql | head',
      'set -e\nexport PGPASSWORD=$P\n# a report\nPGUSER=x timeout 60 psql -f a.sql',
      // What the line itself carries is no file another program may change first.
      "./gen.sh && psql -c 'SELECT 1 -- DROP TABLE t'",
      "./gen.sh; psql <<'EOF'\nSELECT 1 -- DROP TABLE t\nEOF",
      "psql <<'EOF'\nSELECT 1 -- DROP TABLE t\nEOF",
      'kubectl exec -i p -- psql < a.sql',
      'psql "$URL" -f a.sql',
    ]) {
      assert.deepEqual(await writes(line, ctx), [], line);
    }
    for (const line of [
      // The line's runs show a group's last command alone, so nothing a pipe hands on counts as seen.
      'cat a.sql | psql',
      '(gen; cat a.sql) | psql',
      '(read line; psql) < a.sql',
      '(\nread line\npsql\n) 2>&1 \\\n< a.sql',
      'psql < a.sql < b.sql',
      "psql <<'A' < a.sql\nSELECT 1\nA",
      'psql < gone.sql < a.sql',
      // A file another program on the line may change before the client reads it.
      "sed -i 's/^-- //' a.sql && psql -f a.sql",
      'git checkout main -- a.sql; psql < a.sql',
      '$GEN && psql -f a.sql',
      'sh psql-gen.sh && psql -f a.sql',
      '$GEN psql; psql -f a.sql',
      'X="a b" $GEN psql; psql -f a.sql',
      'cd psql; "$GEN"; psql -f ../a.sql',
      '> b.sql; psql -f a.sql',
      'psql -v x=$(./gen.sh) -f a.sql',
      'psql -v x=`./gen.sh` -f a.sql',
      'while true; do psql -f a.sql; ./gen.sh; done',
      "bash -c './gen.sh; psql -f a.sql'",
      'psql -f gone.sql -f a.sql',
      'cat a.sql b.sql | psql',
      'cat a.sql "$F" | psql',
      "printf 'SELECT 1 -- DROP TABLE t' | psql",
      "echo 'SELECT 1 \\n-- DROP TABLE t' | psql",
      'psql <<EOF\nSELECT $x -- DROP TABLE t\nEOF',
      'psql -c "SELECT $x -- DROP TABLE t"',
      'psql "-cSELECT $x -- DROP TABLE t"',
    ]) {
      assert.deepEqual(await writes(line, ctx), ['psql runs DROP'], line);
    }
    for (const line of ['cat a.sql b.sql | kubectl exec -i p -- psql', "kubectl exec -i p -- sh -c 'read line; psql' < a.sql"]) {
      assert.deepEqual(await writes(line, ctx), ['psql runs DROP in a container or on a remote host'], line);
    }
  });

  it('matches whole the SQL of a run whose words make the client echo it or read it another way (#2536)', async () => {
    const note = "'SELECT 1 -- DROP TABLE t'";
    for (const word of ['-v', '-vvv', '--verbose', '--delimiter=x', '--del=x', '--loose-delimiter=x', '--default-character-set=gbk', '--default-c=gbk', '--init-command=x', "-e 'SELECT 2'"]) {
      assert.deepEqual(await writes(`mysql ${word} -e ${note}`), ['mysql runs DROP'], word);
    }
    for (const words of ['-echo app.db', '-init x.sql app.db', "-cmd '.echo on' app.db", "app.db '.trace stdout'"]) {
      assert.deepEqual(await writes(`sqlite3 ${words} ${note}`), ['sqlite3 runs DROP'], words);
    }
    for (const words of ['-L out.log', '-XL out.log', '--log-file=out.log', "-c '\\encoding sjis'", "-c '\\echo x'", '"client_encoding=sjis"']) {
      assert.deepEqual(await writes(`psql ${words} -c ${note}`), ['psql runs DROP'], words);
    }
    for (const line of [`PGCLIENTENCODING=SJIS psql -c ${note}`, `export PGCLIENTENCODING=SJIS; psql -c ${note}`, `PSQLRC=x psql -c ${note}`]) {
      assert.deepEqual(await writes(line), ['psql runs DROP'], line);
    }
    assert.deepEqual(await writes(`psql -c 'SELECT 2' -c ${note}; mysql -e ${note}; sqlite3 app.db 'SELECT 2' ${note}`), []);
  });

  it('finds the writes a document shell evaluates, and none for a read', async () => {
    assert.deepEqual(await writes(`docsh ${URI} --quiet --eval "db.orders.countDocuments({})"`), []);
    assert.deepEqual(await writes(`docsh ${URI} --quiet --eval "db.orders.deleteMany({})"`), ['docsh runs deleteMany']);
    assert.deepEqual(await writes(`docsh ${URI} --quiet --eval "db.orders.updateOne({a:1},{$set:{b:2}})"`), ['docsh runs updateOne']);
    assert.deepEqual(await writes(`docsh ${URI} --quiet --eval "db.orders.aggregate([{$out:'x'}])"`), ['docsh runs $out']);
    assert.deepEqual(await writes(`docsh ${URI} --quiet --eval="db.orders.drop()"; docsh --eval 'db.a.find()'`), ['docsh runs drop']);
  });

  it('finds the writes of a command a container or a remote host runs', async () => {
    const exec = `kubectl exec -n ns deploy/api -- docsh ${URI} --quiet --eval`;
    assert.deepEqual(await writes(`${exec} "db.orders.find().limit(1)"`), []);
    assert.deepEqual(await writes(`${exec} "db.orders.deleteOne({})"`), ['docsh runs deleteOne in a container or on a remote host']);
    assert.deepEqual(await writes('kubectl exec -n ns deploy/kv -- kvcli FLUSHALL'), ['kvcli runs FLUSHALL in a container or on a remote host']);
    assert.deepEqual(await writes("docker exec -i db psql -U app -c 'TRUNCATE rows'; ssh host 'kvcli -n 2 DEL k'"), [
      'psql runs TRUNCATE in a container or on a remote host',
      'kvcli runs DEL in a container or on a remote host',
    ]);
    assert.deepEqual(await writes("kubectl exec -n ns deploy/api -- sh -c 'docsh --eval \"db.a.drop()\"'"), ['docsh runs drop in a container or on a remote host']);
  });

  it('reads the code a host hands a remote command on stdin, but not a file on the remote side', async () => {
    const ctx = context({ [join(APP, 'fix.js')]: 'db.rows.deleteMany({})' });
    assert.deepEqual(await writes('kubectl exec -i -n ns deploy/api -- docsh < fix.js', ctx), ['docsh runs deleteMany in a container or on a remote host']);
    assert.deepEqual(await writes('kubectl exec -n ns deploy/api -- docsh fix.js', ctx), []);
  });

  it('reads document-shell code from a file it runs, a redirect, a here-document or a pipe', async () => {
    const ctx = context({ [join(APP, 'fix.js')]: 'db.rows.deleteMany({})', [join(APP, 'read.js')]: 'db.rows.find()' });
    assert.deepEqual(await writes(`docsh ${URI} fix.js; docsh --file fix.js; docsh ${URI} read.js; docsh missing.js`, ctx), [
      'docsh runs deleteMany',
      'docsh runs deleteMany',
    ]);
    assert.deepEqual(await writes(`docsh ${URI} < fix.js; cat fix.js | docsh ${URI}; cat read.js | docsh`, ctx), ['docsh runs deleteMany', 'docsh runs deleteMany']);
    assert.deepEqual(await writes(`docsh ${URI} <<'EOF'\ndb.rows.insertOne({})\nEOF`), ['docsh runs insertOne']);
    assert.deepEqual(await writes(`echo 'db.rows.drop()' | docsh ${URI}; echo 'db.rows.find()' | docsh`), ['docsh runs drop']);
  });

  it('finds the command a key-value client runs, a Lua script it evaluates, and the commands piped to it', async () => {
    assert.deepEqual(await writes('kvcli -h 127.0.0.1 DEL queue:x; kvcli -h 127.0.0.1 -p 7000 GET k; kvcli SCAN 0; kvcli TTL k; kvcli XLEN s'), ['kvcli runs DEL']);
    assert.deepEqual(await writes(`kvcli EVAL "return kv.call('GET', KEYS[1])" 1 k; kvcli EVAL "kv.call('DEL', KEYS[1])" 1 k`), ['kvcli runs DEL']);
    const ctx = context({ [join(APP, 'cmds.txt')]: 'GET a\nUNLINK b\n', [join(APP, 'trim.lua')]: "kv.call('XTRIM', KEYS[1], 'MAXLEN', 10)" });
    assert.deepEqual(await writes("printf 'GET a\\nSET b 1\\n' | kvcli; cat cmds.txt | kvcli --pipe; kvcli --eval trim.lua del , 1", ctx), [
      'kvcli runs SET',
      'kvcli runs UNLINK',
      'kvcli runs XTRIM',
    ]);
  });

  it('finds the SQL writes psql, mysql and sqlite3 run, and none for a read', async () => {
    const ctx = context({ [join(APP, 'fix.sql')]: 'UPDATE rows SET a = 1;' });
    assert.deepEqual(await writes("psql -c 'DROP TABLE rows'; psql --command='SELECT 1'; psql -f fix.sql; psql -c \"SELECT count(*) FROM rows\"", ctx), [
      'psql runs DROP',
      'psql runs UPDATE',
    ]);
    assert.deepEqual(await writes("mysql -e'DELETE FROM rows'; mysql --execute='SELECT 1'; mysql app < fix.sql", ctx), ['mysql runs DELETE', 'mysql runs UPDATE']);
    assert.deepEqual(await writes("sqlite3 -cmd '.mode csv' app.db 'ALTER TABLE rows ADD a'; sqlite3 app.db 'SELECT 1'"), ['sqlite3 runs ALTER']);
  });

  it('finds the client writes of code node, tsx or ts-node evaluates or runs', async () => {
    const ctx = context({ [join(APP, 'scratchpad', 'fix-rows.cjs')]: DOC_FIX, [join(APP, 'read.cjs')]: DOC_READ, [join(APP, 'plain.js')]: 'rows.deleteMany()' });
    assert.deepEqual(await writes(`node -e "require('docstore')"`), []);
    assert.deepEqual(await writes(`node -e "const r = new (require('kvstore'))(); r.flushall()"`), ['node -e runs flushall']);
    assert.deepEqual(await writes('node scratchpad/fix-rows.cjs; node read.cjs; node plain.js; node missing.cjs', ctx), ['node scratchpad/fix-rows.cjs runs deleteMany']);
    assert.deepEqual(await writes('npx -y tsx scratchpad/fix-rows.cjs; ts-node -P tsconfig.json scratchpad/fix-rows.cjs', ctx), [
      'tsx scratchpad/fix-rows.cjs runs deleteMany',
      'ts-node scratchpad/fix-rows.cjs runs deleteMany',
    ]);
    assert.deepEqual(await writes(`node - <<'EOF'\nimport('docstore').then(() => Model.create({}))\nEOF`), ['node runs create']);
  });

  it('reads no script under a test run or a syntax check, and none whose path is only known when it runs', async () => {
    const ctx = context({ [join(APP, 'scratchpad', 'fix-rows.cjs')]: DOC_FIX });
    assert.deepEqual(await writes('node --test scratchpad/fix-rows.cjs; node --check scratchpad/fix-rows.cjs; node "$SCRIPT"', ctx), []);
  });

  it('lets an entrypoint run without its apply flag, and finds it with one, whatever its code holds', async () => {
    const ctx = context({ [join(APP, 'scripts', 'backfill.ts')]: DOC_FIX }, { entrypoints: [{ path: 'scripts/backfill.ts', applyFlags: ['--apply'] }] });
    assert.deepEqual(await writes('tsx scripts/backfill.ts --dry-run; node ./scripts/backfill.ts', ctx), []);
    assert.deepEqual(await writes(`tsx scripts/backfill.ts --apply; node '${join(APP, 'scripts', 'backfill.ts')}' --apply=yes`, ctx), [
      'tsx scripts/backfill.ts runs with --apply',
      `node ${join(APP, 'scripts', 'backfill.ts')} runs with --apply`,
    ]);
  });

  it('reads a PowerShell line', async () => {
    assert.deepEqual(await writes("docsh --eval 'db.a.drop()'; kvcli GET k", { ...context(), dialect: 'powershell' }), ['docsh runs drop']);
  });
});

describe('dbWritesOf, each client, runner and option it reads', () => {
  // Forward slashes on every host: a bash line reads a backslash as an escape, so `join`'s Windows path would name another file.
  const FIX = 'scratchpad/fix-rows.cjs';
  const KV_CODE = "const r = new (require('kvstore'))(); r.flushall()";
  const scripts = (): DbWriteContext =>
    context({ [join(APP, 'scratchpad', 'fix-rows.cjs')]: DOC_FIX, [join(APP, 'fix.cjs')]: DOC_FIX, [join(APP, 'read.cjs')]: DOC_READ });

  it('finds the SQL writes of mariadb, the long option forms and SQL a redirect hands the client', async () => {
    const ctx = context({ [join(APP, 'fix.sql')]: 'UPDATE rows SET a = 1;' }, NO_RULES);
    assert.deepEqual(await writes("mariadb -e 'DELETE FROM rows'", ctx), ['mariadb runs DELETE']);
    assert.deepEqual(await writes("psql --command 'DELETE FROM rows'; mysql --execute 'DELETE FROM rows'", ctx), ['psql runs DELETE', 'mysql runs DELETE']);
    assert.deepEqual(await writes('psql app < fix.sql; psql app 0< fix.sql; sqlite3 app.db < fix.sql', ctx), ['psql runs UPDATE', 'psql runs UPDATE', 'sqlite3 runs UPDATE']);
  });

  it("reads sqlite3's -cmd as SQL and skips the value of its valued options, never reading a database name as SQL", async () => {
    assert.deepEqual(await writes("sqlite3 -cmd 'DELETE FROM rows' app.db"), ['sqlite3 runs DELETE']);
    assert.deepEqual(await writes("sqlite3 -cmd '.mode csv' backups/pre-update.db 'SELECT 1'; sqlite3 -init x.sql backups/pre-update.db 'SELECT 1'"), []);
  });

  it('reads no value joined to a long single-dash option, and none for a short option that ends the line', async () => {
    assert.deepEqual(await writes("sqlite3 '-cmdDROP TABLE rows' app.db"), []);
    // A file at the folder's own path: a bare -f read as a joined empty value would name the folder and find this write.
    assert.deepEqual(await writes('docsh -f', context({ [APP]: 'db.rows.drop()' })), []);
  });

  it('matches an entrypoint by its whole path, with or without ./, never by part of a folder name or by an empty path', async () => {
    const apply = (path: string): DbWriteContext => context({}, { entrypoints: [{ path, applyFlags: ['--apply'] }] });
    assert.deepEqual(await writes('tsx scripts/backfill.ts --apply', apply('./scripts/backfill.ts')), ['tsx scripts/backfill.ts runs with --apply']);
    assert.deepEqual(await writes('node xscripts/backfill.ts --apply', apply('scripts/backfill.ts')), []);
    assert.deepEqual(await writes("node '' --apply", apply('./')), []);
  });

  it('finds the script a package runner runs, past its valued options and by a bin path, and none it only knows at run time', async () => {
    for (const line of [
      `pnpx tsx ${FIX}`,
      `npx -p tsx tsx ${FIX}`,
      `npx --package tsx tsx ${FIX}`,
      `npx -w packages/api tsx ${FIX}`,
      `npx ./node_modules/.bin/tsx ${FIX}`,
    ]) {
      assert.deepEqual(await writes(line, scripts()), [`tsx ${FIX} runs deleteMany`], line);
    }
    // As with a program word the line itself only knows at run time, which the line's walker never reads as a run.
    assert.deepEqual(await writes(`npx $BIN/tsx ${FIX}`, scripts()), []);
  });

  it("finds the script node runs past its preload and env-file options, and none under an option that runs no script", async () => {
    for (const options of ['-r dotenv/config', '--require dotenv/config', '--import tsx', '--env-file .env']) {
      assert.deepEqual(await writes(`node ${options} ${FIX}`, scripts()), [`node ${FIX} runs deleteMany`], options);
    }
    for (const option of ['--test', '--check', '-c', '--version', '-v', '--help', '-h']) {
      assert.deepEqual(await writes(`node ${option} ${FIX}`, scripts()), [], option);
    }
  });

  it('finds the client writes of code node evaluates or prints, named by the option without its value', async () => {
    assert.deepEqual(await writes(`node --eval "${KV_CODE}"; node -p "${KV_CODE}"; node --print "${KV_CODE}"`), [
      'node --eval runs flushall',
      'node -p runs flushall',
      'node --print runs flushall',
    ]);
    assert.deepEqual(await writes(`node --eval="${KV_CODE}"; node --print="${KV_CODE}"`), ['node --eval runs flushall', 'node --print runs flushall']);
  });

  it('reads the code node takes on stdin from a pipe or a here-document, not a file named after the - word', async () => {
    assert.deepEqual(await writes('cat fix.cjs | node', scripts()), ['node runs deleteMany']);
    // Each file the printer pipes is one input; a write they share is named once.
    assert.deepEqual(await writes('cat fix.cjs fix.cjs | node', scripts()), ['node runs deleteMany']);
    assert.deepEqual(await writes(`node - read.cjs <<'EOF'\n${DOC_FIX}EOF`, scripts()), ['node runs deleteMany']);
  });

  it('finds a document-shell file named by -f, and reads no file named by a connection string, an option or an address', async () => {
    // Files at the words' written text: reading an option or an address word as a script would find these writes.
    const ctx = context({
      [join(APP, 'fix-rows')]: 'db.rows.deleteMany({})',
      [join(APP, 'db.example.com', 'app')]: 'db.rows.drop()',
      [join(APP, '--quiet.js')]: 'db.rows.drop()',
      [join(APP, 'scheme://h/app.js')]: 'db.rows.drop()',
    });
    assert.deepEqual(await writes('docsh -f fix-rows', ctx), ['docsh runs deleteMany']);
    assert.deepEqual(await writes('docsh db.example.com/app --eval "db.a.find()"', ctx), []);
    assert.deepEqual(await writes('docsh --quiet.js', ctx), []);
    assert.deepEqual(await writes('docsh scheme://h/app.js', ctx), []);
  });

  it('finds a key-value command past valued options, in any case, and an EVAL in lower case', async () => {
    assert.deepEqual(await writes('kvcli -p 7000 DEL k; kvcli -a "$KV_AUTH" DEL k; kvcli del k'), ['kvcli runs DEL', 'kvcli runs DEL', 'kvcli runs DEL']);
    assert.deepEqual(await writes(`kvcli eval "kv.call('DEL', KEYS[1])" 1 k`), ['kvcli runs DEL']);
    assert.deepEqual(await writes("echo -n 'DEL k' | kvcli"), ['kvcli runs DEL']);
  });

  it('reads what a PowerShell writer or file reader pipes to a client', async () => {
    const ctx = { ...context({ [join(APP, 'fix.js')]: 'db.rows.deleteMany({})' }), dialect: 'powershell' as const };
    assert.deepEqual(await writes("Write-Output 'DEL k' | kvcli", ctx), ['kvcli runs DEL']);
    for (const reader of ['Get-Content', 'gc', 'type']) {
      assert.deepEqual(await writes(`${reader} fix.js | docsh`, ctx), ['docsh runs deleteMany'], reader);
    }
  });

  it('reads the string a PowerShell statement opens with as the text it pipes to a client', async () => {
    const ctx = { ...context(), dialect: 'powershell' as const };
    assert.deepEqual(await writes("'DEL k' | kvcli; \"DEL k\" | kvcli; write 'DEL k' | kvcli", ctx), ['kvcli runs DEL', 'kvcli runs DEL', 'kvcli runs DEL']);
    assert.deepEqual(await writes("@'\nGET a\nDEL k\n'@ | kvcli", ctx), ['kvcli runs DEL']);
    assert.deepEqual(await writes("'DROP TABLE t;' | psql", ctx), ['psql runs DROP']);
    assert.deepEqual(await writes(`@'\n${DOC_FIX}'@ | node -`, ctx), ['node runs deleteMany']);
    assert.deepEqual(await writes(`@'\n${DOC_FIX}'@ | kubectl exec -i deploy/x -- node -`, ctx), ['node runs deleteMany in a container or on a remote host']);
    assert.deepEqual(await writes("'GET k' | kvcli", ctx), []);
    // Named limits: a variable's value or a .NET call's result is only known when the line runs.
    assert.deepEqual(await writes("$c | kvcli; [IO.File]::ReadAllText('f') | docsh", ctx), []);
  });

  it('reads no input or script whose name is only known when the line runs, and no printer option as a file', async () => {
    // A file at the word's written text: reading a dynamic word as a name would find this write.
    const ctx = context({
      [join(APP, '$FILE')]: 'db.rows.deleteMany({})',
      [join(APP, '$SCRIPT')]: DOC_FIX,
      [join(APP, '-n')]: 'db.rows.drop()',
      [join(APP, 'read.js')]: 'db.rows.find()',
    });
    for (const line of ['docsh < "$FILE"', 'cat "$FILE" | docsh', 'node "$SCRIPT"', 'cat -n read.js | docsh']) {
      assert.deepEqual(await writes(line, ctx), [], line);
    }
  });

  it('reads a piped file from the folder its printer runs in, and no relative file under a folder it cannot know', async () => {
    const ctx = context({ [join(APP, 'fix.js')]: 'db.rows.deleteMany({})', 'fix.sql': 'DROP TABLE rows;' });
    assert.deepEqual(await writes('(cd sub && cat ../fix.js) | docsh', ctx), ['docsh runs deleteMany']);
    assert.deepEqual(await writes('cd "$D" && psql -f fix.sql', ctx), []);
  });

  it('still reads a relative script after a folder command behind a prefix (T8082)', async () => {
    const ctx = context({ [join(APP, 'fix.sql')]: 'DROP TABLE rows;' });
    for (const prefixed of ['command cd .', 'HOME=/w cd', 'OLDPWD=/w cd -', 'builtin cd "$D"']) {
      assert.deepEqual(await writes(`${prefixed}; psql -f fix.sql`, ctx), ['psql runs DROP'], prefixed);
    }
  });

  it('still reads a relative script after a folder command in a block, a pipe or behind a set OLDPWD (T8138)', async () => {
    const ctx = context({ [join(APP, 'fix.sql')]: 'DROP TABLE rows;' });
    for (const moved of ['if a; then cd sub; fi', 'cd . | a', '{ cd .; } | a', 'cd .; OLDPWD=/srv; cd -']) {
      assert.deepEqual(await writes(`${moved}; psql -f fix.sql`, ctx), ['psql runs DROP'], moved);
    }
  });

  it("reads no host file a remote line names, and no host input a remote pipe's receiver does not take", async () => {
    const ctx = context({ [join(APP, 'fix.js')]: 'db.rows.deleteMany({})' });
    const hostPath = join(APP, 'fix.js').replace(/\\/g, '/');
    assert.deepEqual(await writes(`kubectl exec -n ns deploy/api -- docsh ${hostPath}`, ctx), []);
    assert.deepEqual(await writes("kubectl exec -i p -- sh -c 'cat /x | docsh' < fix.js", ctx), []);
  });

  it('reads a remote line by the dialect of the shell that runs it, not the host line', async () => {
    // ssh hands the remote shell one line; bash there drops the backslashes, so the echo hands the client
    // `db.a.drop()`, where PowerShell would keep them. A `sh -c` line is bash under any host, so it proves no dialect.
    const ctx = { ...context(), dialect: 'powershell' as const };
    assert.deepEqual(await writes(String.raw`ssh h 'echo db.a.drop\(\) | docsh'`, ctx), [
      'docsh runs drop in a container or on a remote host',
    ]);
  });
});

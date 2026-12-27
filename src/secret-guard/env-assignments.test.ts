import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import { EnvAssignments } from './env-assignments.ts';
import { DEFAULT_SECRET_ENV_NAMES, SecretNames } from './names.ts';

const join = (...parts: string[]): string => parts.join('');
const PASSWORD = join('s3', 'cret', 'Value9');
const KEY = join('Qx7mRt', '_Lp4wZn');
/** A password with a mark inside, at which a bare value stops. */
const MARKED = join('Xk9#mQ2', 'vR7pL4z');
const assignments = new EnvAssignments(new SecretNames(DEFAULT_SECRET_ENV_NAMES));
const values = (finder: EnvAssignments, text: string): string[] => finder.hitsIn(text).map(({ value }) => value);

describe('EnvAssignments', () => {
  it('finds the value of each secret variable an environment dump prints', () => {
    const dump = join('HOME=/c/u\nDB_PASS', 'WORD=', PASSWORD, '\nNODE_ENV=production\nOPENAI_API_', 'KEY=', KEY, '\n');
    assert.deepEqual(assignments.hitsIn(dump), [
      { id: 'env-assignment', description: 'value of a secret variable', value: PASSWORD },
      { id: 'env-assignment', description: 'value of a secret variable', value: KEY },
    ]);
  });

  it('stops the value at a quote or a shell operator, as docker inspect and a command line frame it', () => {
    assert.deepEqual(values(assignments, join('"Env": ["DB_PASS', 'WORD=', PASSWORD, '", "PORT=8080"]')), [PASSWORD]);
    assert.deepEqual(values(assignments, join('export API_', 'KEY=', KEY, '; npm start')), [KEY]);
  });

  it('passes source code, which spaces the assignment or names a lower-case variable', () => {
    for (const text of [join('const token = ', KEY), 'token: string', join('api_', 'key=', KEY), join('$API_', 'KEY=', KEY)]) {
      assert.deepEqual(values(assignments, text), [], text);
    }
  });

  it('passes a value that only names, points to or counts a secret', () => {
    const plain = [
      'TOKEN_LIMIT=200000',
      'KEY_FILE=/a/b.pem',
      'KEY_FILE=C:\\k\\b.pem',
      'TOKEN=$(gh auth token)',
      'TOKEN=SOME_READ_TOKEN',
      'GITHUB_TOKEN=***',
      'TOKEN_TYPE=bearer',
      'DB_PASSWORD=${DB_PASSWORD}',
    ];
    assert.deepEqual(plain.filter((text) => assignments.hitsIn(text).length > 0), []);
  });

  it('ends a value at an escaped line break or tab when what comes before it is plain, as a string in code writes one (T7294)', () => {
    const plain = [
      "{ kind: 'whole', text: 'API_KEY=word\\n' }",
      'DB_PASSWORD=Viewer\\r\\nPORT=80',
      'GITHUB_TOKEN=bearer\\tPORT=80',
      'API_KEY=redacted\\nDB_PASSWORD=${DB_PASSWORD}\\n',
      // A file's own text doubles the backslash of a printf escape (T6609): the run of backslashes is one escape.
      "printf 'API_KEY=%s\\\\nGITHUB_TOKEN=%s\\\\n' \"$key\" \"$tok\"",
      'API_KEY=word\\\\\\\\n',
    ];
    assert.deepEqual(plain.filter((text) => assignments.hitsIn(text).length > 0), []);
  });

  it('keeps a secret before an escape a hit as a whole, and finds one after a plain value and an escape (T7294)', () => {
    assert.deepEqual(values(assignments, join('API_', 'KEY=', KEY, '\\n')), [join(KEY, '\\n')]);
    assert.deepEqual(values(assignments, join('API_', 'KEY=', KEY, '\\\\nPORT=80')), [join(KEY, '\\\\nPORT=80')]);
    assert.deepEqual(values(assignments, join("printf 'API_", 'KEY=%s\\nDB_PASS', 'WORD=', PASSWORD, "\\n'")), [join(PASSWORD, '\\n')]);
    assert.deepEqual(values(assignments, join('GITHUB_TOKEN=word\\\\nDB_PASS', 'WORD=', PASSWORD)), [PASSWORD]);
    assert.deepEqual(values(assignments, join('GITHUB_TOKEN=word\\r\\nDB_PASS', 'WORD=', PASSWORD)), [PASSWORD]);
  });

  it('passes a parameter expansion that trims, cuts, cases or measures the variable, with a plain operand (#2591)', () => {
    // Built from parts and judged by count with a numbered label, so no line here or in a failure holds the shape.
    const name = join('TOK', 'EN=');
    const edits = [
      join('${TOK', 'EN//[[:space:]]/}'),
      join('${TOK', 'EN#*:}'),
      join('${TOK', 'EN%%@*}'),
      join('${#TOK', 'EN}'),
      join('${TOK', 'EN^^}'),
      join('${TOK', 'EN/#Bearer/}'),
      join('${TOK', 'EN//-/_}'),
      join('${TOK', 'EN%.*}'),
      join('${TOK', 'EN//x/$OTHER}'),
    ];
    edits.forEach((edit, index) => assert.equal(assignments.hitsIn(join(name, edit, '\n')).length, 0, `edit ${index}`));
  });

  it('still finds a secret in an expansion: a default, or a key as its pattern or replacement', () => {
    const name = join('TOK', 'EN=');
    const keyed = [
      join('${TOK', 'EN:-', KEY, '}'),
      join('${TOK', 'EN#', KEY, '}'),
      join('${TOK', 'EN//x/', KEY, '}'),
      join('${TOK', 'EN//[a]', KEY, '*/}'),
      join('${TOK', 'EN}', KEY),
      join('${TOK', 'EN//[', KEY, ']/}'),
      join('${TOK', 'EN//[[:alnum:]', KEY, ']/}'),
      join('${TOK', 'EN//', KEY.slice(0, 3), '*', KEY.slice(3, 6), '*', KEY.slice(6, 9), '*', KEY.slice(9, 13), '/}'),
    ];
    keyed.forEach((edit, index) => assert.equal(assignments.hitsIn(join(name, edit, '\n')).length, 1, `keyed ${index}`));
  });

  it('passes one Title-case word, a role or a mode, as it passes the lower-case word', () => {
    // A live pod env listing (T2399): Grafana's anonymous role setting holds a role name. Built from parts so no line
    // of this file holds the name and its value together.
    const roleSetting = join('GF_AUTH_ANONYMOUS_', 'ORG_ROLE');
    for (const role of ['Viewer', 'Admin', 'Editor', 'Basic']) {
      assert.deepEqual(values(assignments, join(roleSetting, '=', role, '\n')), [], role);
    }
  });

  it('still finds a capitalised value that is more than one plain word', () => {
    const roleSetting = join('GF_AUTH_ANONYMOUS_', 'ORG_ROLE');
    for (const value of [join('Sum', 'mer24'), join('Qx7m', 'Rt9w'), join('Sum', 'mer.')]) {
      assert.deepEqual(values(assignments, join(roleSetting, '=', value, '\n')), [value], value);
    }
  });

  it("judges a URL by its login, password, secret-named parameters and token-shaped path segments, and keeps the whole URL", () => {
    const hook = join('Qx7mRt9w', 'Lp4wZn2kV8');
    const urls = [
      join('DB_URL=db://app:', PASSWORD, '@db.example.net:5432/app'),
      join('DB_URL=https://', KEY, '@git.example.com/o/r.git'),
      join('DB_URL=https://api.example.com/v1/items?page=2&access_', 'token=', KEY, '&sort=asc'),
      join('DB_URL=https://app.example.com/callback#state=s1&access_', 'token=', KEY),
      join('SLACK_WEBHOOK_URL=https://hooks.example.com/services/T0A1B2C3/', hook),
    ];
    for (const assignment of urls) {
      assert.deepEqual(values(assignments, join(assignment, ' more')), [assignment.slice(assignment.indexOf('=') + 1)], assignment);
    }
  });

  it('passes a URL with no login, password or secret in its parameters or path, as a connection string with a certificate file', () => {
    const plain = [
      'DB_URL=db+srv://cluster0.ab12c.example.net/?authMechanism=GSSAPI&authSource=$external&tls=true&tlsCertificateKeyFile=pem',
      'DB_URL=db://db.example.net:5432/app_2024?sslmode=require',
      join('DB_URL=db://app', '@db.example.net/app'),
      'CACHE_URL=cache://kv.local:6379/0',
      'DB_URL=https://api.example.com/v2/user-profile-settings-v2',
      'DB_URL=https://x.example.com/?token=${TOKEN}&password=<password>',
      join('DB_URL=https://api.example.com/items?cursor=', KEY),
    ];
    assert.deepEqual(plain.filter((text) => assignments.hitsIn(text).length > 0), []);
  });

  it('passes the setting a git config key names, and still reads a URL or a token there (T2001)', () => {
    const name = join('GIT_CONFIG_', 'KEY_12=');
    const settings = ['core.hooksPath', 'http.extraHeader', 'branch.feature/x.remote', join('http.https', '://host.example/.extraHeader')];
    assert.deepEqual(settings.filter((setting) => assignments.hitsIn(join(name, setting)).length > 0), []);
    const insteadOf = join('url.https', '://', KEY, '@host.example/.insteadOf');
    assert.deepEqual(values(assignments, join(name, insteadOf)), [insteadOf]);
    assert.deepEqual(values(assignments, join(name, KEY)), [KEY]);
    const dotted = join('9', KEY, '.x');
    assert.deepEqual(values(assignments, join(name, dotted)), [dotted]);
  });

  it("keeps that reading to git's own variable (T2001)", () => {
    const setting = 'core.hooksPath';
    const names = [join('API_', 'KEY='), join('GIT_CONFIG_', 'KEY='), join('MY_GIT_CONFIG_', 'KEY_0='), join('GIT_CONFIG_', 'KEY_0_TOKEN=')];
    assert.deepEqual(names.map((name) => values(assignments, join(name, setting))), names.map(() => [setting]));
  });

  it('passes a function call assigned to a secret name, as code and notes write one, and keeps a token before ( a hit (T1924)', () => {
    for (const call of ['buildSessionHelper(', 'makeToken()', 'ReadKey(x)', 'resolve(']) {
      assert.deepEqual(values(assignments, join('TEST_TOKEN=', call)), [], call);
    }
    const tokens = [KEY, join('aB3dE5fG7h', 'I9jK1lM3nO'), join('Rtw', 'LpwZn'), join('Qx', 'mRtw')];
    for (const token of tokens) {
      assert.deepEqual(values(assignments, join('API_', 'KEY=', token, '(')), [token], token);
    }
    assert.deepEqual(values(assignments, join('API_', 'KEY=', 'buildSessionHelper', ' (')), ['buildSessionHelper'], 'a space before ( is no call');
  });

  it('passes a variable whose name is not a secret one', () => {
    assert.deepEqual(values(assignments, join('HOME=/c/u\nBUILD_ID=', KEY)), []);
  });

  it("takes a team's own name, and keeps one printable with a later !pattern", () => {
    const team = new EnvAssignments(new SecretNames([...DEFAULT_SECRET_ENV_NAMES, '^STRIPE_', '!^TOKENIZERS_']));
    assert.deepEqual(values(team, join('STRIPE_LIVE=', KEY)), [KEY]);
    assert.deepEqual(values(team, join('TOKENIZERS_CACHE=', KEY)), []);
    assert.deepEqual(values(assignments, join('STRIPE_LIVE=', KEY)), []);
  });

  describe('a YAML or JSON map (T2957)', () => {
    const HEX = '3f9a0c7e'.repeat(8);

    it('finds a 64-hex value under a secret name, quoted or bare, as a secrets file or an env map writes it', () => {
      const yaml = join('stringData:\n  DB_PASS', 'WORD: "', PASSWORD, '"\n  SIGNING_', 'KEY: "', HEX, '"\n');
      assert.deepEqual(values(assignments, yaml), [PASSWORD, HEX]);
      for (const text of [join('SIGNING_', "KEY: '", HEX, "'"), join('SIGNING_', 'KEY: ', HEX, ' # rotated'), join('{"SIGNING_', 'KEY": "', HEX, '"}')]) {
        assert.deepEqual(values(assignments, text), [HEX], text);
      }
    });

    it('gives the hits of both forms in the order found', () => {
      assert.deepEqual(values(assignments, join('SIGNING_', 'KEY: ', HEX, '\nAPI_', 'KEY=', KEY)), [HEX, KEY]);
    });

    it('keeps a digest printable under a name that is not a secret one', () => {
      assert.deepEqual(values(assignments, join('IMAGE_DIGEST: "', HEX, '"\nCHECKSUM: ', HEX)), []);
    });

    it('passes code, a sentence, a workflow expression, a placeholder and an empty or block value', () => {
      const plain = [
        'API_KEY: string;',
        'SECRET_NAMES: readonly string[];',
        'API_KEY: config.apiKey,',
        'PRIVATE_KEY: fs.readFileSync(path),',
        "INVALID_TOKEN: 'The token is invalid',",
        'const pick = cached ? SECRET_KEY : fallback1x9;',
        'GH_TOKEN: ${{ secrets.GH_TOKEN }}',
        '"GH_TOKEN": "${{ secrets.GH_TOKEN }}"',
        'API_KEY: ${API_KEY}',
        'API_KEY: <key>',
        'TOKEN_TTL: 3600',
        "AUTH_TOKEN: ''",
        'PRIVATE_KEY: |-',
      ];
      assert.deepEqual(plain.filter((text) => assignments.hitsIn(text).length > 0), []);
    });

    it('reads a block value past the characters YAML keeps inside it, as a flow map would not (N1)', () => {
      const marks = join('x7Qm#9vR,2pL(4kT[8wZ{1nB;6yH<3cJ>5');
      assert.deepEqual(values(assignments, join('  DB_PASS', 'WORD: ', marks, '\n')), [marks]);
      assert.deepEqual(values(assignments, join('DB_PASS', 'WORD: ', marks, ' # rotated')), [marks]);
      assert.deepEqual(values(assignments, join('SIGNING_', 'KEY: Ab3(', HEX, ')')), [join('Ab3(', HEX, ')')]);
    });

    it('masks a words-only password in a block map, as the assignment form does (N1)', () => {
      const words = join('correct', 'Horse', 'Battery');
      assert.deepEqual(values(assignments, join('DB_PASS', 'WORD: ', words)), [words]);
      assert.deepEqual(values(assignments, join('DB_PASS', 'WORD=', words)), [words]);
    });

    it('reads a block value with a blank in it to the line end or its comment, not to its first blank (F1)', () => {
      const spaced = join('Xk9#mQ2 vR7pL4', 'zT8wN3');
      assert.deepEqual(values(assignments, join('  DB_PASS', 'WORD: ', spaced, '\n  PORT: 80\n')), [spaced]);
      assert.deepEqual(values(assignments, join('DB_PASS', 'WORD: ', spaced, '  # rotated')), [spaced]);
      assert.deepEqual(values(assignments, join('DB_PASS', 'WORD: token ', HEX)), [join('token ', HEX)]);
    });

    it('reads a block value that opens with a character a flow map value never holds (F1b)', () => {
      for (const opener of ['(', ')', ';', '<']) {
        const value = join(opener, 'Xk9mQ2vR7pL4', 'zT8wN3');
        assert.deepEqual(values(assignments, join('DB_PASS', 'WORD: ', value)), [value], value);
        assert.deepEqual(values(assignments, join('{DB_PASS', 'WORD: ', value, '}')), [], `flow ${value}`);
      }
    });

    it('finds a value under a quoted name with no blank after its colon, as compact JSON writes it (F2)', () => {
      assert.deepEqual(values(assignments, join('{"PORT":80,"SIGNING_', 'KEY":"', HEX, '"}')), [HEX]);
      assert.deepEqual(values(assignments, join('{"SIGNING_', 'KEY":', HEX, '}')), [HEX]);
      assert.deepEqual(values(assignments, join('SIGNING_', 'KEY:', HEX)), []);
    });

    it('still stops a flow map value where the map goes on', () => {
      assert.deepEqual(values(assignments, join('{SIGNING_', 'KEY: ', HEX, ', PORT: 80}')), [HEX]);
      assert.deepEqual(values(assignments, join('env: {PORT: 80, SIGNING_', 'KEY: ', HEX, '}')), [HEX]);
      assert.deepEqual(values(assignments, join('{ API_', 'KEY: config.apiKey, PORT: 80 }')), []);
    });

    it('passes a member of code, a reference and a sentence in a block map', () => {
      const plain = [
        'API_KEY: string | undefined;',
        "PRIVATE_KEY: fs.readFileSync(path, 'utf8'),",
        '  SECRET_KEY: process.env.SECRET_KEY,',
        'DB_PASSWORD: $(DB_PASSWORD_FROM_VAULT)',
        'API_KEY: $(cat key file)',
        'AUTH_TOKEN: token expired',
      ];
      assert.deepEqual(plain.filter((text) => assignments.hitsIn(text).length > 0), []);
    });

    it('reads a key that follows a word of prose as one word, not the rest of the sentence (T7305)', () => {
      const prose = [
        'verdict PASS: T4182 at b839ef7fe on main (T7294), every check green',
        'export const DEFAULT_SECRET_ENV_NAMES: readonly string[] = [',
        'note API_KEY: rotated by hand at 21:00, see the log (T7303)',
        'the API_KEY: ${{ secrets.API_KEY }} as the workflow writes it',
      ];
      for (const line of prose) assert.deepEqual(values(assignments, line), [], line);
    });

    it('still finds the word after a key in prose, less the punctuation that ends a sentence (T7305)', () => {
      assert.deepEqual(values(assignments, `note API_KEY: ${KEY} and more words`), [KEY]);
      assert.deepEqual(values(assignments, `the DB_PASSWORD: ${PASSWORD}.`), [PASSWORD]);
      assert.deepEqual(values(assignments, `${'a'.repeat(200_000)} API_KEY: ${KEY}`), [KEY]);
    });

    it('reads a key after a word that ends a clause or holds a hyphen as prose, one word (T7305, T7396, T7399)', () => {
      const prose = [
        "tr-security gave the security verdict on T7289's card: PASS: two pushes, same refspecs, lease e8f9d6fab9",
        'teamrig approved T7032: Re-audit PASS: holds at 73b0d464d5, range-diff clean',
        'the verdict, PASS: one commit e8f9d6fab9 and its spec',
      ];
      for (const line of prose) assert.deepEqual(values(assignments, line), [], line);
      assert.deepEqual(values(assignments, `the card: API_KEY: ${HEX} and more words`), [HEX]);
      assert.deepEqual(values(assignments, `Re-audit API_KEY: ${HEX}.`), [HEX]);
    });

    it("keeps a block map's reading after a file name grep prints with no line number (T7305)", () => {
      const value = `${PASSWORD} with blanks`;
      assert.deepEqual(values(assignments, `values.yaml:  DB_PASSWORD: ${value}`), [value]);
    });

    it("keeps a block map's reading for a key at its line start, after a list dash or an output's own prefix (T7305)", () => {
      const value = `${PASSWORD} with blanks`;
      const lines = [
        `DB_PASSWORD: ${value}`,
        `  DB_PASSWORD: ${value}`,
        `- DB_PASSWORD: ${value}`,
        `env:\n  DB_PASSWORD: ${value}`,
        `    12\tDB_PASSWORD: ${value}`,
        `deploy/app.yaml:12:  DB_PASSWORD: ${value}`,
      ];
      for (const line of lines) assert.deepEqual(values(assignments, line), [value], line);
    });

    it('ends a block value where the code string holding its line closes (T7412)', () => {
      // Joined, so a read of this spec holds no YAML line in a string for the redactor to judge.
      const reference = join('$', '{{ secrets.CI_', 'TOKEN }}');
      const plain = [
        join("      '          TO", 'KEN: ', reference, "',"),
        join("'GH_TO", 'KEN: ', reference, "',"),
        join('"  API_', 'KEY: ', reference, '",'),
        join('`  API_', 'KEY: ', reference, '`;'),
      ];
      assert.deepEqual(plain.filter((text) => assignments.hitsIn(text).length > 0), []);
      for (const quote of ["'", '"', '`']) {
        const line = join(quote, '  DB_PASS', 'WORD: ', PASSWORD, quote, ',');
        assert.deepEqual(values(assignments, line), [PASSWORD], line);
      }
      assert.deepEqual(values(assignments, join("'  API_", 'KEY: ', KEY)), [KEY], 'a string with no close on its line reads to the line end');
    });

    it('reads a key after a prose word that opens with a quote, backtick, paren, bracket or diff sign as prose (T7520)', () => {
      const status = join('PA', 'SS');
      const rest = `${status}: T4182 at b839ef7fe on main (T7294), every check green`;
      const prose = [
        `'verdict ${rest}`,
        `"verdict ${rest}`,
        `\`verdict ${rest}`,
        `(verdict ${rest}`,
        `[verdict ${rest}`,
        `+verdict ${rest}`,
        `-verdict ${rest}`,
        `+    '("verdict ${rest}`,
        `('the verdict, ${rest}`,
      ];
      for (const line of prose) assert.deepEqual(values(assignments, line), [], line);
      assert.deepEqual(values(assignments, `'note ${status}: ${KEY} and more words`), [KEY]);
      assert.deepEqual(values(assignments, `('card: ${status}: ${HEX}.`), [HEX]);
    });

    it("keeps a block map's reading after a bare diff sign or a list dash, which holds no letter (T7520)", () => {
      const value = `${PASSWORD} with blanks`;
      const name = join('PASS', 'WORD');
      const lines = [`+ ${name}: ${value}`, `- ${name}: ${value}`, `+  ${name}: ${value}`, `+- ${name}: ${value}`];
      for (const line of lines) assert.deepEqual(values(assignments, line), [value], line);
    });

    it('reads a key after a number that follows a word of prose as prose, one word (T7759)', () => {
      const status = join('PA', 'SS');
      const prose = [
        `check 3 ${status}: T4182 at b839ef7fe on main, every spec green`,
        `the check #3 ${status}: T4182 at b839ef7fe on main`,
        `'round 2.1 ${status}: T4182 at b839ef7fe on main`,
        `the round (2) ${status}: T4182 at b839ef7fe on main`,
      ];
      for (const line of prose) assert.deepEqual(values(assignments, line), [], line);
      assert.deepEqual(values(assignments, `check 3 ${status}: ${KEY} and more words`), [KEY]);
    });

    it("keeps a block map's reading after a line number, which follows no word of prose (T7759)", () => {
      const value = `${PASSWORD} with blanks`;
      const name = join('PASS', 'WORD');
      const lines = [`12 ${name}: ${value}`, `    12\t${name}: ${value}`, `    12  ${name}: ${value}`, `values.yaml: 12 ${name}: ${value}`, `line 12: ${name}: ${value}`];
      for (const line of lines) assert.deepEqual(values(assignments, line), [value], line);
    });

    it('passes a plain word that ends a regex literal in code after a key in prose (T7776)', () => {
      const status = join('PA', 'SS');
      const code = [
        `assert.match(out, /last line is no ${status}: more$/u);`,
        `assert.match(out, /last line is no ${status}: more/);`,
        `if (/last line is no ${status}: more$/iu.test(out)) return;`,
        `const LAST = /last line is no ${status}: more$/;`,
        `assert.match(out, /no ${status}: more$/u);`,
        `assert.match(out, /^${status}: more$/u);`,
      ];
      for (const line of code) assert.deepEqual(values(assignments, line), [], line);
    });

    it('still finds a value that ends a regex literal, or ends like one with no literal open (T7776)', () => {
      const name = join('PASS', 'WORD');
      assert.deepEqual(values(assignments, `assert.match(out, /the ${name}: ${KEY}$/u);`), [KEY]);
      assert.deepEqual(values(assignments, `the ${name}: more$/u and more words`), ['more$/u']);
      assert.deepEqual(values(assignments, `see /etc/app for the ${name}: more$/u`), ['more$/u']);
    });

    it('reads a key after an opening paren, a range, a date or a declaration keyword as prose, one word (T7799)', () => {
      const label = join('PRIV', 'ATE');
      const name = join('PASS', 'WORD');
      const prose = [
        `rows 1-8 (${label}: private file, public texts name it only).`,
        `the verdict (${label}: never in a public place, T4182).`,
        `# T7942 design, second version, 12-25. ${label}: keep out of every public place, see design.md`,
        `the audit 2026-12-25 ${label}: keep T4182 out of design.md`,
        `src/a.ts:39:const ${name}_KINDS: Readonly<Record<Kind, true>> = { close: true };`,
        `39:let ${name}: ReadonlySet<string> = x;`,
      ];
      for (const line of prose) assert.deepEqual(values(assignments, line), [], line);
    });

    it("keeps a block map's reading where the paren or the date opens the line or follows an output's prefix (T7799)", () => {
      const name = join('PASS', 'WORD');
      const value = `${MARKED} and tail`;
      const lines = [`(${name}: ${value}`, `2026-12-25 ${name}: ${value}`, `values.yaml: 12-25 ${name}: ${value}`];
      for (const line of lines) assert.deepEqual(values(assignments, line), [value], line);
    });

    it('passes a constant a member passes on and a workflow expression cut at its line end (T7799)', () => {
      const plain = [
        join('  PASS', 'WORD: TO', 'KEN,'),
        join('  GH_TO', 'KEN: ${{ github.token'),
        join('  GH_TO', 'KEN: ${{ secrets.CI_TOKEN }'),
        join('  GH_TO', 'KEN: ${{ steps.app_login.outputs.value'),
      ];
      for (const line of plain) assert.deepEqual(values(assignments, line), [], line);
    });

    it('still finds capitals that are no constant name and a cut expression that holds a literal (T7799)', () => {
      const name = join('PASS', 'WORD');
      const found = [
        join('XKCDQ', 'WRTZPL,'),
        join('JBSWYDPEHP', 'KPXPJBSWYD,'),
        join('HUN', 'TER'),
        join("${{ github.token || '", MARKED),
        join('${{ ', MARKED),
        join('${{ secrets.', HEX),
        join('${{ secrets.Xk9', 'mQ2vR7pL4z'),
      ];
      for (const value of found) assert.deepEqual(values(assignments, `  ${name}: ${value}`), [value], value);
    });

    it('reads a cut expression of many one-capital parts in time in proportion to it (T7799)', () => {
      const lineOf = (parts: number): string => join('  GH_TO', 'KEN: ${{ a.0', '.A'.repeat(parts), '!');
      // A part read two ways doubles the time per part: 26 of them take seconds, so this fails before the growth check hangs.
      const started = performance.now();
      assignments.hitsIn(lineOf(26));
      assert.ok(performance.now() - started < 1000, 'a short line took a second or more');
      assertGrowsLinearly('one-capital parts', lineOf, (line) => assignments.hitsIn(line), { base: 1000 });
    });

    it('finds a password after a key in prose as a whole, whatever mark stands inside it (T7799)', () => {
      const name = join('PASS', 'WORD');
      const places = ['the login ', 'the login (', 'version, 12-25. ', 'check 3 ', '39:const '];
      for (const place of places) {
        for (const mark of ['', '#', ';', ',', '(', '{', '[']) {
          const value = join('Xk9', mark, 'mQ2vR7pL4z');
          const line = `${place}${name}: ${value} and more`;
          assert.deepEqual(values(assignments, line), [value], line);
        }
      }
      const common = join('Summer', '#2024');
      assert.deepEqual(values(assignments, `the login ${name}: ${common} and more`), [common]);
    });

    it('passes a run of prose or code joined by marks after a key in prose (T7799)', () => {
      const status = join('PA', 'SS');
      const runs = [
        'teamrig#4011',
        'README.md#Section2',
        'T4182(T7294)',
        '[text](link)',
        'Readonly<Record',
        `([b839ef7](https://github.com/teamrig/teamrig/commit/${'b839ef7fe0'.repeat(4)}))`,
      ];
      for (const run of runs) {
        const line = `the verdict ${status}: ${run} and more`;
        assert.deepEqual(values(assignments, line), [], line);
      }
    });

    it('still finds a value glued to a placeholder, as the assignment form does', () => {
      assert.deepEqual(values(assignments, join('API_', 'KEY: ${API_KEY}', KEY)), [join('${API_KEY}', KEY)]);
    });
  });
});

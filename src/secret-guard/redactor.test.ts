import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isRecord } from '../core/guards.ts';
import { SecretShapes } from '../core/secret-shapes.ts';
import type { ToolAnswer } from '../ports/host/index.ts';
import { EnvAssignments } from './env-assignments.ts';
import { DEFAULT_SECRET_ENV_NAMES, SecretNames } from './names.ts';
import { answerTexts, KEPT_LEVELS, MAX_ACCOUNTS, TOO_DEEP, ToolOutputRedactor, type SecretFinder } from './redactor.ts';

const join = (...parts: string[]): string => parts.join('');
const TOKEN = join('gh', 'p_', 'a1'.repeat(18));
const OTHER_TOKEN = join('gh', 'p_', 'b2'.repeat(18));
const PASSWORD = join('s3', 'cret', 'Value9');
const GITHUB = '[redacted GitHub token]';
const VARIABLE = '[redacted value of a secret variable]';
const finders: readonly SecretFinder[] = [new SecretShapes(), new EnvAssignments(new SecretNames(DEFAULT_SECRET_ENV_NAMES))];
const redactor = new ToolOutputRedactor(finders);

describe('ToolOutputRedactor', () => {
  it('replaces a secret in a Bash result, in stdout and stderr alike, and keeps every key and non-string value', () => {
    const response = { stdout: join('token ', TOKEN, '\n'), stderr: join('auth with ', TOKEN, ' failed'), interrupted: false, isImage: false, noOutputExpected: false };
    assert.deepEqual(redactor.redact(response), {
      response: { stdout: join('token ', GITHUB, '\n'), stderr: join('auth with ', GITHUB, ' failed'), interrupted: false, isImage: false, noOutputExpected: false },
      classes: ['GitHub token'],
      accounts: new Map(),
      cut: false,
      secrets: [{ value: TOKEN, kind: 'GitHub token', shapes: ['github-token'] }],
    });
  });

  it('replaces a value one string held in every other string, where no shape frames it', () => {
    const response = { stdout: join('DB_PASS', 'WORD=', PASSWORD), stderr: join('login refused for ', PASSWORD), interrupted: false, isImage: false };
    const { response: redacted } = redactor.redact(response);
    assert.deepEqual(redacted, { stdout: join('DB_PASS', 'WORD=', VARIABLE), stderr: join('login refused for ', VARIABLE), interrupted: false, isImage: false });
  });

  it("replaces a secret inside a Read result's file content", () => {
    const file = { filePath: 'C:/w/.env', content: join('PORT=8080\nAPI_', 'KEY=', PASSWORD, '\n'), numLines: 2, startLine: 1, totalLines: 2 };
    const { response, classes } = redactor.redact({ type: 'text', file });
    assert.deepEqual(response, { type: 'text', file: { ...file, content: join('PORT=8080\nAPI_', 'KEY=', VARIABLE, '\n') } });
    assert.deepEqual(classes, ['value of a secret variable']);
  });

  it("replaces a secret in a Grep result's content and in each item of its file list", () => {
    const response = { mode: 'content', numFiles: 2, filenames: ['a.env', join('dump-', TOKEN, '.txt')], content: join('a.env:3:GH_', 'TOKEN=', TOKEN), numLines: 1, totalLines: 1 };
    assert.deepEqual(redactor.redact(response).response, {
      ...response,
      filenames: ['a.env', join('dump-', GITHUB, '.txt')],
      content: join('a.env:3:GH_', 'TOKEN=', GITHUB),
    });
  });

  it('replaces the longest value first, so a password inside a found URL leaves no part behind', () => {
    const url = join('postgres://app:', PASSWORD, '@db.local/app');
    const { response, classes } = redactor.redact({ stdout: join('DATABASE_URL=', url, '\nretry with ', PASSWORD) });
    assert.deepEqual(response, { stdout: join('DATABASE_URL=', VARIABLE, '\nretry with [redacted credentials in a URL]') });
    assert.deepEqual([...classes].sort(), ['credentials in a URL', 'value of a secret variable']);
  });

  it("replaces the token a URL gives as its login and keeps GitHub's fixed x-oauth-basic password", () => {
    const login = join('Qx7m', 'Rt9w'.repeat(6));
    assert.deepEqual(redactor.redact({ stdout: join('origin https://', login, ':x-oauth-', 'basic', '@github.com/o/r.git (fetch)') }), {
      response: { stdout: join('origin https://[redacted credentials in a URL]:x-oauth-basic', '@github.com/o/r.git (fetch)') },
      classes: ['credentials in a URL'],
      accounts: new Map([['credentials in a URL', ['a login at github.com']]]),
      cut: false,
      secrets: [{ value: login, kind: 'credentials in a URL', shapes: ['url-login-token'] }],
    });
  });

  it('names the accounts of each kind once and at most five, under the kind a value was kept as', () => {
    const urls = ['one', 'two', 'one', 'three', 'four', 'five', 'six'].map((host, index) => join('https://app:', PASSWORD, String(index), '@', host, '.local/'));
    const { accounts } = redactor.redact({ stdout: [...urls, join('https://app:', TOKEN, '@github.com/o/r')].join('\n') });
    assert.equal(MAX_ACCOUNTS, 5);
    assert.deepEqual(
      accounts,
      new Map([
        ['credentials in a URL', ['one', 'two', 'three', 'four', 'five'].map((host) => `login app at ${host}.local`)],
        ['GitHub token', ['login app at github.com']],
      ]),
    );
  });

  it('leaves a placeholder and gives back the same result when nothing was found', () => {
    const response = { stdout: 'GITHUB_TOKEN=***\nTOKEN=${TOKEN}\nhttps://user:<password>@host', stderr: '', interrupted: false };
    const redaction = redactor.redact(response);
    assert.equal(redaction.response, response);
    assert.deepEqual(redaction.classes, []);
  });

  it('scans up to the cap: a value past it stays unless it was found before, and the cut is reported', () => {
    const capped = new ToolOutputRedactor(finders, TOKEN.length + 5);
    const { response, cut } = capped.redact({ stdout: TOKEN, stderr: join('more ', TOKEN, ' and ', OTHER_TOKEN) });
    assert.deepEqual(response, { stdout: GITHUB, stderr: join('more ', GITHUB, ' and ', OTHER_TOKEN) });
    assert.equal(cut, true);
    assert.equal(capped.redact({ stdout: 'short' }).cut, false);
  });

  it("replaces a secret in an MCP tool's list of content blocks and keeps the list's shape", () => {
    const response = [{ type: 'text', text: join('token ', TOKEN) }, { type: 'image', data: 'aGk=', mimeType: 'image/png' }];
    const { response: redacted, classes } = redactor.redact(response);
    assert.deepEqual(redacted, [{ type: 'text', text: join('token ', GITHUB) }, { type: 'image', data: 'aGk=', mimeType: 'image/png' }]);
    assert.deepEqual(classes, ['GitHub token']);
  });

  it('replaces a secret in an answer given as text, such as JSON text, and gives back text', () => {
    const { response, classes } = redactor.redact(JSON.stringify({ token: TOKEN, ok: true }));
    assert.equal(response, JSON.stringify({ token: GITHUB, ok: true }));
    assert.deepEqual(classes, ['GitHub token']);
  });

  it('gives back the same list or text when nothing was found', () => {
    const list = [{ type: 'text', text: 'ok' }];
    assert.equal(redactor.redact(list).response, list);
    assert.equal(redactor.redact('ok').response, 'ok');
  });

  it('keeps the first description a value was found with', () => {
    const first: SecretFinder = { hitsIn: (text) => (text.includes(PASSWORD) ? [{ id: 'one', description: 'first kind', value: PASSWORD }] : []) };
    const second: SecretFinder = { hitsIn: (text) => (text.includes(PASSWORD) ? [{ id: 'two', description: 'second kind', value: PASSWORD }] : []) };
    const { response, classes } = new ToolOutputRedactor([first, second]).redact({ stdout: PASSWORD, count: 3, nested: [{ note: null }] });
    assert.deepEqual(response, { stdout: '[redacted first kind]', count: 3, nested: [{ note: null }] });
    assert.deepEqual(classes, ['first kind']);
  });

  it('names every shape that found a value, once each, under the kind it was kept as', () => {
    const one: SecretFinder = { hitsIn: (text) => (text.includes(PASSWORD) ? [{ id: 'one', description: 'first kind', value: PASSWORD }] : []) };
    const two: SecretFinder = { hitsIn: (text) => (text.includes(PASSWORD) ? [{ id: 'two', description: 'second kind', value: PASSWORD }] : []) };
    const { secrets } = new ToolOutputRedactor([one, two, one]).redact({ stdout: PASSWORD, stderr: PASSWORD });
    assert.deepEqual(secrets, [{ value: PASSWORD, kind: 'first kind', shapes: ['one', 'two'] }]);
    assert.deepEqual(redactor.redact({ stdout: 'ok' }).secrets, []);
  });
});

describe('ToolOutputRedactor: answers of any depth', () => {
  const LEVELS = 20_000;
  /** `inner` inside `levels` lists or records, one in the other. */
  const nested = (inner: unknown, levels: number, wrap: (value: unknown) => ToolAnswer): ToolAnswer => {
    let answer = wrap(inner);
    for (let level = 1; level < levels; level += 1) answer = wrap(answer);
    return answer;
  };
  const wraps: readonly (readonly [string, (value: unknown) => ToolAnswer])[] = [
    ['lists', (value) => [value]],
    ['records', (value) => ({ next: value })],
  ];

  for (const [name, wrap] of wraps) {
    it(`finds a secret ${LEVELS} ${name} down, and gives an answer without it that JSON.stringify can print`, () => {
      const { response, classes } = redactor.redact(nested(TOKEN, LEVELS, wrap));
      assert.deepEqual(classes, ['GitHub token']);
      const printed = JSON.stringify(response);
      assert.equal(printed.includes(TOKEN), false);
      assert.equal(printed.includes(TOO_DEEP), true);
    });

    it(`keeps ${KEPT_LEVELS} ${name} whole and puts the notice in place of the next one`, () => {
      assert.equal(JSON.stringify(redactor.redact(nested(TOKEN, KEPT_LEVELS, wrap)).response), JSON.stringify(nested(GITHUB, KEPT_LEVELS, wrap)));
      assert.equal(JSON.stringify(redactor.redact(nested(TOKEN, KEPT_LEVELS + 1, wrap)).response), JSON.stringify(nested(TOO_DEEP, KEPT_LEVELS, wrap)));
    });
  }

  it('replaces a secret beside a deep part, and gives a deep answer without one back as it is', () => {
    const { response } = redactor.redact({ stdout: TOKEN, deep: nested('ok', LEVELS, (value) => [value]) });
    assert.equal(isRecord(response) ? response['stdout'] : undefined, GITHUB);
    const clean = nested('ok', LEVELS, (value) => [value]);
    assert.equal(redactor.redact(clean).response, clean);
  });

  it('reads the texts depth first, in the order the answer holds them, and no key', () => {
    assert.deepEqual(answerTexts({ a: 'one', b: ['two', { c: 'three', d: [['four'], 5, null] }, 'five'], e: { f: 'six' }, g: true }), ['one', 'two', 'three', 'four', 'five', 'six']);
    assert.deepEqual(answerTexts('alone'), ['alone']);
    assert.deepEqual(answerTexts(undefined), []);
  });
});

describe('ToolOutputRedactor: placeholders after a secret-looking name', () => {
  const tokenName = 'X_API_' + 'TOKEN';
  const untouched = (text: string): { classes: readonly string[]; stdout: unknown } => {
    const { response, classes } = redactor.redact({ stdout: text });
    return { classes, stdout: isRecord(response) ? response['stdout'] : undefined };
  };
  // Built at run time so the repository's own scans see no secret here.
  const GHP = join('gh', 'p_', 'Zq8Lm2Nx5Rt7Vw1Yb4Cd6Fg9Hj3Kp0Sa8De');
  const AWS = join('AKIA', 'IOSFODNN7', 'EXAMPLE');

  it('leaves a value that is exactly one placeholder, and opens no rotation', () => {
    const exempt = [
      `${tokenName}=%s`,
      `${tokenName}=%-10s`,
      `${tokenName}=%q`,
      `${tokenName}=$tok`,
      `${tokenName}=\${TOK}`,
      `${tokenName}=<token>`,
      `${tokenName}=`,
      `printf '${tokenName}=%s\\nY_ACCOUNT_ID=%s\\n' "$tok" "$id"`,
      `printf '${tokenName}=%s\\nY_ACCOUNT_ID=%s\\n'`,
      `${tokenName}=%s; echo done`,
    ];
    for (const text of exempt) assert.deepEqual(untouched(text), { classes: [], stdout: text }, text);
  });

  it('still redacts a real secret beside a placeholder, or glued to one', () => {
    const risky = [
      `A_TOKEN=%s B_TOKEN=${GHP}`,
      `printf 'A_TOKEN=%s\\nB_TOKEN=${GHP}\\n'`,
      `${tokenName}=%s${AWS}`,
      `${tokenName}=$X-realsecretvalue123`,
      `${tokenName}=\${X}abc123def456ghi`,
      `${tokenName}=<x>sk-live-abcdef123456`,
      `${tokenName}=${PASSWORD}`,
    ];
    for (const text of risky) {
      const { classes, stdout } = untouched(text);
      assert.notEqual(classes.length, 0, text);
      assert.notEqual(stdout, text, text);
      for (const secret of [GHP, AWS, 'realsecretvalue123', 'abc123def456ghi', 'sk-live-abcdef123456', PASSWORD]) {
        assert.ok(typeof stdout === 'string' && !stdout.includes(secret), `${secret} left in: ${stdout}`);
      }
    }
  });

  it('passes a package.json export whose key names a token and whose value is a relative script path', () => {
    for (const text of ['"./cli/pkg-token": "./dist/cli/pkg-token.js",', '"./token": "../lib/token.mjs"']) {
      assert.deepEqual(untouched(text), { classes: [], stdout: text }, text);
    }
  });

  it('still redacts a quoted value that only starts like a path', () => {
    const text = join('"api_', 'token": "./', 'Qx7mRt_Lp4wZn92/x"');
    assert.notEqual(untouched(text).classes.length, 0);
  });
});

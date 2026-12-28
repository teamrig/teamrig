import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gitContextProblem, parseGitSettings } from './git-context.ts';
import type { CredentialAsk } from './git-credential.ts';

/** Put after a URL's userinfo from here, so the repository's scrub does not read `user@host` as an e-mail address. */
const HOST = 'git.example';
const ASK: CredentialAsk = { protocol: 'https', host: HOST, path: 'acme/app.git', username: undefined };
type Entry = readonly [scope: string, key: string, value?: string];

function printed(...entries: readonly Entry[]): string {
  return entries.map(([scope, key, value]) => `${scope}\0${key}${value === undefined ? '' : `\n${value}`}\0`).join('');
}

const ONE_HELPER: Entry = ['local', 'credential.https://git.example.helper', 'ours'];

function problem(entries: readonly Entry[], ask: CredentialAsk = ASK, env: Readonly<Record<string, string | undefined>> = {}): string | undefined {
  return gitContextProblem(ask, { settings: printed(...entries), env });
}

describe('parseGitSettings', () => {
  it('reads each scope, key and value, a key with no value and a value with line breaks', () => {
    assert.deepEqual(parseGitSettings(printed(['local', 'a.b', 'x\ny'], ['command', 'c.d'])), [
      { scope: 'local', key: 'a.b', value: 'x\ny' },
      { scope: 'command', key: 'c.d', value: undefined },
    ]);
    assert.deepEqual(parseGitSettings(''), []);
  });

  it('reads no other shape', () => {
    for (const text of ['local', 'local\0', 'local\0a.b\nx', '\0a.b\0', 'local\0\0']) {
      assert.equal(parseGitSettings(text), undefined, JSON.stringify(text));
    }
  });
});

describe('gitContextProblem', () => {
  it('finds none with one helper and the settings teamrig itself passes git', () => {
    assert.equal(problem([ONE_HELPER, ['command', 'core.fsmonitor', 'false'], ['command', 'core.quotepath', 'false'], ['command', 'advice.detachedhead', 'false']]), undefined);
  });

  it('refuses any other command-line setting, naming it without its URL or value', () => {
    assert.match(problem([ONE_HELPER, ['command', 'core.fsmonitor', '/tmp/x']]) ?? '', /core\.fsmonitor set/u);
    const why = problem([ONE_HELPER, ['command', `http.https://name:word@${HOST}.extraheader`, 'hidden']]) ?? '';
    assert.match(why, /http\.<pattern>\.extraheader set/u);
    assert.doesNotMatch(why, /word|hidden/u);
  });

  it('counts each helper that may answer, from the last reset that surely applies', () => {
    assert.equal(problem([['system', 'credential.helper', 'manager'], ['local', 'credential.https://git.example.helper', ''], ONE_HELPER]), undefined);
    assert.equal(problem([['system', 'credential.helper', 'manager'], ['global', 'credential.helper', ''], ONE_HELPER]), undefined);
    assert.equal(problem([['system', 'credential.https://other.example.helper', 'manager'], ONE_HELPER]), undefined);
    assert.match(problem([]) ?? '', /0 credential helpers/u);
    for (const pattern of ['https://*.example', 'https://git.example/acme', `https://name@${HOST}`, 'git.example', 'https://GIT.example:443/']) {
      assert.match(problem([ONE_HELPER, ['global', `credential.${pattern}.helper`, 'cache']]) ?? '', /2 credential helpers/u, pattern);
    }
    assert.match(problem([['system', 'credential.helper', 'manager'], ['local', 'credential.https://*.example.helper', ''], ONE_HELPER]) ?? '', /2 credential helpers/u);
  });

  it('refuses TLS checks turned off for the host, by a setting or a variable in any case', () => {
    for (const [key, value] of [['http.sslverify', 'false'], ['http.sslverify', ''], ['http.https://git.example/.sslverify', '0'], ['http.https://*.example.sslverify', 'no']] as const) {
      assert.match(problem([ONE_HELPER, ['global', key, value]]) ?? '', /TLS check/u, key);
    }
    for (const entry of [['global', 'http.sslverify', 'True'], ['global', 'http.sslverify'], ['global', 'http.https://other.example.sslverify', 'false']] as const) {
      assert.equal(problem([ONE_HELPER, entry]), undefined, entry.join(' '));
    }
    assert.match(problem([ONE_HELPER], ASK, { git_ssl_no_verify: '' }) ?? '', /GIT_SSL_NO_VERIFY is set/u);
  });

  it('refuses a git that traces, naming the variable in any case and never its value', () => {
    const traced: readonly (readonly [name: string, value: string])[] = [
      ['GIT_TRACE', '1'],
      ['GIT_TRACE', '/tmp/hidden.log'],
      ['git_trace_curl', 'true'],
      ['GIT_TRACE_PACKET', '2'],
      ['GIT_TRACE2', 'hidden'],
      ['GIT_TRACE2_EVENT', '/tmp/hidden'],
      // git traces the transfer for any value of this one.
      ['GIT_CURL_VERBOSE', '1'],
      ['GIT_CURL_VERBOSE', '0'],
      ['GIT_CURL_VERBOSE', ''],
      ['GIT_TRACE_REDACT', '0'],
      ['GIT_TRACE_REDACT', 'false'],
      ['GIT_TRACE_REDACT', ''],
    ];
    for (const [name, value] of traced) {
      const why = problem([ONE_HELPER], ASK, { [name]: value }) ?? '';
      assert.ok(why.startsWith(`${name.toUpperCase()} is set so that git may write the key to a trace`), `${name}=${value}: ${why}`);
      assert.doesNotMatch(why, /hidden/u, name);
    }
  });

  it('finds none with each trace off, or with what git hands a helper while its config sets a trace2 target', () => {
    for (const env of [
      { GIT_TRACE: '', GIT_TRACE_CURL: '0', GIT_TRACE2: 'False' },
      { GIT_TRACE_REDACT: '1' },
      { GIT_TRACE: undefined, GIT_CURL_VERBOSE: undefined },
      { GIT_TRACE2_PARENT_SID: '20261228T104400Z-H1-P1', GIT_TRACE2_PARENT_NAME: 'fetch' },
      { GIT_TRACER: '1', MY_GIT_TRACE: '1' },
    ]) {
      assert.equal(problem([ONE_HELPER], ASK, env), undefined, JSON.stringify(env));
    }
  });

  it('refuses settings it cannot read, and a request with no https or plain host', () => {
    assert.match(gitContextProblem(ASK, { settings: undefined, env: {} }) ?? '', /could not be read/u);
    assert.match(gitContextProblem(ASK, { settings: 'local', env: {} }) ?? '', /could not be read/u);
    assert.equal(problem([ONE_HELPER], { ...ASK, protocol: 'ssh' }), 'teamrig answers https only, not ssh');
    for (const host of [undefined, '', `name@${HOST}`]) {
      assert.equal(problem([ONE_HELPER], { ...ASK, host }), 'the request names no plain host', String(host));
    }
  });
});

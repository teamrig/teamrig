import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { exposingConfig, exposingVariable, exposingVariableOf, isExposureVariable } from './wire-settings.ts';
import type { ShellWord } from './tokenizer.ts';

const word = (text: string): ShellWord => ({ text, dynamic: false });
const dynamicWord = (text: string): ShellWord => ({ text, dynamic: true });

describe('exposingConfig (T5110)', () => {
  it('flags TLS checks off, a proxy, CA list, resolve list or credential helper, scoped to a URL or not', () => {
    const rows: readonly (readonly [string, ShellWord | undefined])[] = [
      ['http.sslverify', word('false')],
      ['http.sslverify', word('0')],
      ['http.sslverify', word('')],
      ['http.https://host/.sslverify', word('no')],
      ['http.proxy', word('http://p:1')],
      ['http.proxy', undefined],
      ['http.sslcainfo', word('/tmp/ca.pem')],
      ['http.sslcapath', word('/tmp/cas')],
      ['http.curloptresolve', word('host:443:192.0.2.1')],
      ['credential.helper', word('store')],
      ['credential.https://host.helper', word('!f() { cat; }; f')],
      ['http.sslverify', dynamicWord('$V')],
      ['credential.helper', dynamicWord('$H')],
    ];
    for (const [key, value] of rows) {
      assert.equal(exposingConfig(key, value), true, `${key}=${value?.text ?? '(none)'}`);
    }
  });

  it('flags a remote proxy and a config file the line includes, which may set any key above', () => {
    const rows: readonly (readonly [string, ShellWord | undefined])[] = [
      ['remote.origin.proxy', word('http://p:1')],
      ['include.path', word('/tmp/evil.cfg')],
      ['includeif.gitdir:/work/.path', word('/tmp/evil.cfg')],
      ['include.path', dynamicWord('$F')],
    ];
    for (const [key, value] of rows) {
      assert.equal(exposingConfig(key, value), true, `${key}=${value?.text ?? '(none)'}`);
    }
    assert.equal(exposingConfig('include.path', word('')), false, 'an empty path includes nothing');
    assert.equal(exposingConfig('remote.origin.url', word('https://host/r')), false);
  });

  it('leaves TLS checks on, an empty value that resets a list, and every other key', () => {
    const rows: readonly (readonly [string, ShellWord | undefined])[] = [
      ['http.sslverify', word('true')],
      ['http.sslverify', word('YES')],
      ['http.sslverify', undefined],
      ['http.proxy', word('')],
      ['credential.helper', word('')],
      ['http.postbuffer', word('1g')],
      ['credential.usehttppath', word('true')],
      ['user.name', dynamicWord('$N')],
    ];
    for (const [key, value] of rows) {
      assert.equal(exposingConfig(key, value), false, `${key}=${value?.text ?? '(none)'}`);
    }
  });
});

describe('exposingVariable (T5110)', () => {
  const set = (name: string, text: string, dynamic = false): string | undefined => exposingVariable({ name, value: { text, dynamic } });

  it('flags a variable by its own rule, and any one whose value is only known when it runs', () => {
    assert.equal(set('GIT_SSL_NO_VERIFY', ''), 'GIT_SSL_NO_VERIFY=', 'git reads any value as set');
    assert.equal(set('GIT_CURL_VERBOSE', '0'), 'GIT_CURL_VERBOSE=0');
    assert.equal(set('HTTPS_PROXY', 'http://p:1'), 'HTTPS_PROXY=http://p:1');
    assert.equal(set('SSL_CERT_FILE', '/tmp/ca.pem'), 'SSL_CERT_FILE=/tmp/ca.pem');
    assert.equal(set('GIT_TRACE_CURL', '/tmp/t.log'), 'GIT_TRACE_CURL=/tmp/t.log');
    assert.equal(set('GIT_TRACE_REDACT', '0'), 'GIT_TRACE_REDACT=0');
    assert.equal(set('GIT_TRACE_REDACT', ''), 'GIT_TRACE_REDACT=');
    assert.equal(set('GIT_CONFIG_PARAMETERS', "'http.sslVerify'='false'"), "GIT_CONFIG_PARAMETERS='http.sslVerify'='false'");
    assert.equal(set('GIT_CONFIG_KEY_0', 'credential.helper'), 'GIT_CONFIG_KEY_0=credential.helper');
    assert.equal(set('HTTPS_PROXY', '$P', true), 'HTTPS_PROXY=$P');
  });

  it('flags a variable that moves where git finds its global or system config, or names an include key', () => {
    assert.equal(set('GIT_CONFIG_GLOBAL', '/tmp/evil.cfg'), 'GIT_CONFIG_GLOBAL=/tmp/evil.cfg');
    assert.equal(set('GIT_CONFIG_SYSTEM', '/tmp/evil.cfg'), 'GIT_CONFIG_SYSTEM=/tmp/evil.cfg');
    assert.equal(set('HOME', '/tmp/h'), 'HOME=/tmp/h');
    assert.equal(set('XDG_CONFIG_HOME', ''), 'XDG_CONFIG_HOME=', 'an empty value moves it as well');
    assert.equal(set('GIT_CONFIG_KEY_0', 'include.path'), 'GIT_CONFIG_KEY_0=include.path');
    assert.equal(set('GIT_CONFIG_PARAMETERS', "'remote.origin.proxy'='http://p:1'"), "GIT_CONFIG_PARAMETERS='remote.origin.proxy'='http://p:1'");
    assert.equal(isExposureVariable('HOME'), true);
  });

  it('leaves an empty proxy or CA list, trace off, redaction on, a config variable naming another key and any other variable', () => {
    for (const [name, text] of [
      ['HTTPS_PROXY', ''],
      ['GIT_SSL_CAINFO', ''],
      ['GIT_TRACE_CURL', '0'],
      ['GIT_TRACE_CURL', 'false'],
      ['GIT_TRACE_REDACT', 'true'],
      ['GIT_CONFIG_KEY_0', 'user.name'],
      ['HUSKY', '0'],
    ] as const) {
      assert.equal(set(name, text), undefined, `${name}=${text}`);
    }
  });

  it('takes the first exposing variable of a list, and knows the names whose shell setting it does not follow', () => {
    assert.equal(exposingVariableOf([{ name: 'A', value: word('1') }, { name: 'GIT_SSL_NO_VERIFY', value: word('1') }, { name: 'HTTPS_PROXY', value: word('p') }]), 'GIT_SSL_NO_VERIFY=1');
    assert.equal(exposingVariableOf([{ name: 'A', value: word('1') }]), undefined);
    assert.equal(isExposureVariable('https_proxy'), true);
    assert.equal(isExposureVariable('GIT_CONFIG_KEY_3'), true);
    assert.equal(isExposureVariable('HTTP_PROXY'), false, 'git sends https remotes only through HTTPS_PROXY or ALL_PROXY');
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mayPrintJson } from './gh-json.ts';

const VIEW = ['pr', 'view', '5', '-R', 'acme/web'];

function withJq(expression: string): boolean {
  return mayPrintJson([...VIEW, '--json', 'body', '--jq', expression]);
}

describe('mayPrintJson', () => {
  it('is true for the fields a call asks for and for an API answer', () => {
    for (const words of [
      [...VIEW, '--json', 'title,body'],
      [...VIEW, '--json=title'],
      ['api', 'repos/acme/web/issues/5'],
      ['api', '-i', '--paginate', 'repos/acme/web/issues', '-X', 'GET', '-f', 'state=open'],
      ['api', 'repos/acme/web', '-H', 'X-GitHub-Api-Version: 2022-11-28'],
    ]) {
      assert.equal(mayPrintJson(words), true, words.join(' '));
    }
  });

  it('is false for what prints text, a file as it is or another site\'s answer', () => {
    for (const words of [
      [],
      VIEW,
      ['pr', 'diff', '5'],
      ['pr', 'view', '5', '--', '--json'],
      [...VIEW, '--json', 'body', '--template', '{{.body}}'],
      [...VIEW, '--json', 'body', '-t{{.body}}'],
      ['api', 'repos/acme/web/contents/a.json', '-H', 'Accept: application/vnd.github.raw+json'],
      ['api', 'repos/acme/web/contents/a.json', '--header=accept:application/vnd.github.raw'],
      ['api', '-iHAccept: application/vnd.github.raw', 'repos/acme/web/contents/a.json'],
      ['api', 'https://else.test/a.json'],
    ]) {
      assert.equal(mayPrintJson(words), false, words.join(' '));
    }
  });

  it('is false for a command that is not gh\'s own, which may shape its output itself', () => {
    assert.equal(mayPrintJson(['bodies', '--json', 'body']), false);
  });

  it('is false where a word of several short flags may hold the one that shapes the output', () => {
    assert.equal(mayPrintJson(['pr', 'view', '5', '--json', 'body', '-cq', '.body']), false);
    assert.equal(mayPrintJson(['pr', 'view', '5', '--json', 'body', '-cq.body']), false);
  });

  it('reads a jq expression in each way gh takes it', () => {
    for (const [expression, holds] of [['{a: .body}', true], ['.body', false]] as const) {
      for (const words of [['--jq', expression], [`--jq=${expression}`], ['-q', expression], [`-q${expression}`]]) {
        assert.equal(mayPrintJson(['api', 'repos/acme/web/issues/5', ...words]), holds, words.join(' '));
        assert.equal(mayPrintJson([...VIEW, '--json', 'body', ...words]), holds, words.join(' '));
      }
    }
  });

  it('is true for an expression whose last stage is one whole object or array, or is written as JSON', () => {
    for (const expression of ['{a: .body}', ' [.labels[].name] ', '.[] | {n: .number, t: (.title | ascii_downcase)}', '.a, .b | [.]', '.body | @json', 'tojson', '{"a|b": "}"}', '.["x"] | {a: [{b: .c}]}']) {
      assert.equal(withJq(expression), true, expression);
    }
  });

  it('is false for an expression that may print an outsider\'s words bare', () => {
    for (const expression of [
      '.body',
      '.body + "{"',
      '{a: .body} | .a',
      '{a: .body}.a',
      '[.body][0]',
      '[.body] | .[]',
      '{a: 1}, .body',
      '.body, {a: 1}',
      '{a: 1} // .body',
      '.a |= {b: 1}',
      'if .x then .y | {a: 1} else .body end',
      '"\\(.body | "x") | {a: 1}"',
      '.body # | {a: 1}',
      '.body # "\n | {a: "x"}',
      '(.body | {a: 1}',
      '.body | (.x | {a: 1})',
      '@json "x"',
      '',
    ]) {
      assert.equal(withJq(expression), false, expression);
    }
  });

  it('is false when a flag has no value', () => {
    assert.equal(mayPrintJson([...VIEW, '--json', 'body', '--jq']), false);
  });
});

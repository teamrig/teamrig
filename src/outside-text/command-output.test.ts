import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readOutput } from './command-output.ts';
import type { OutputForm, ScreenContext } from './flags.ts';
import type { OfferSites } from './offers.ts';
import { rawScreen, textScreen } from './screen.ts';

const CONTEXT: ScreenContext = {
  author: 'outside',
  ownComments: () => new Set(),
  known: { repository: () => false, package: () => false, link: () => false },
};
const SITES: OfferSites = { readers: new Map(), shorthandHosts: new Map() };
const SCREENS = { text: textScreen(SITES, []), raw: rawScreen(SITES, []) };

/** A backslash, so an expected escape is told from the character it stands for. */
const B = '\\';

interface Read {
  readonly lines: readonly string[];
  readonly kinds: readonly string[];
}

function readAs(form: OutputForm, raw: string): Read {
  const { lines, flags } = readOutput(raw, form, SCREENS, CONTEXT);
  return { lines, kinds: flags.map((flag) => flag.kind) };
}

function asText(raw: string): Read {
  return readAs('text', raw);
}

function asJson(raw: string): Read {
  return readAs('json', raw);
}

describe('readOutput of text', () => {
  it('gives clean output back as it was, its columns and blank lines kept', () => {
    assert.deepEqual(asText('4119\tFix login\tOPEN\r\n\n4120\tשלום\tMERGED\n'), {
      lines: ['4119\tFix login\tOPEN', '', '4120\tשלום\tMERGED'],
      kinds: [],
    });
    assert.deepEqual(asText(''), { lines: [], kinds: [] });
  });

  it('ends a line at a lone carriage return, so no line is drawn over another', () => {
    assert.deepEqual(asText('passed\rfailed').lines, ['passed', 'failed']);
  });

  it('escapes and flags what is not drawn', () => {
    assert.deepEqual(asText('a\u200bb\tc\ufe01\ufe02d\n'), { lines: [`a${B}u200bb\tc${B}u{fe01}${B}u{fe02}d`], kinds: ['unseen'] });
  });

  it('escapes a colour code and raises no flag for it', () => {
    for (const code of ['', '0', '1;31', '38;5;8', '48;2;8;8;8', '1;38;5;8;4']) {
      assert.deepEqual(asText(`\u001b[${code}mok`), { lines: [`${B}x1b[${code}mok`], kinds: [] }, code);
    }
  });

  it('flags a code that conceals, and an escape sequence that is no colour', () => {
    for (const code of ['8m', '08m', '0;8m', '38;5;1;8m', '38;8m', '38;5m\u001b[8m', '38:5:8m', '2J', '1A']) {
      assert.deepEqual(asText(`\u001b[${code}ok`).kinds, ['unseen'], code);
    }
  });

  it('sees a link that a colour code splits', () => {
    assert.deepEqual(asText('see https://el\u001b[0mse.test/x').kinds, ['link']);
  });

  it('escapes a byte order mark and raises no flag where a program writes one', () => {
    for (const before of ['', 'one\n', '+', '-', ' ', 'build\tRun tests\t', '\u001b[32m+']) {
      const { lines, kinds } = asText(`${before}\ufeffname`);
      assert.deepEqual(kinds, [], JSON.stringify(before));
      assert.ok(lines.at(-1)?.endsWith(`${B}ufeffname`), JSON.stringify(before));
    }
  });

  it('flags a byte order mark anywhere else, and a second one', () => {
    for (const text of ['na\ufeffme', '++\ufeffname', '\ufeff\ufeffname', '+\ufeff\ufeffname']) {
      assert.deepEqual(asText(text).kinds, ['unseen'], JSON.stringify(text));
    }
  });

  it('reads JSON as text when the call does not print JSON', () => {
    assert.deepEqual(asText('{"body":"a\u200bb"}'), { lines: [`{"body":"a${B}u200bb"}`], kinds: ['unseen'] });
  });
});

describe('readOutput of a diff or a log', () => {
  it('prints it as text is printed, with the flags of its own screen', () => {
    const diff = '+a\tlink https://else.test/x\r\n+\n-npm install left-helper\n';
    assert.deepEqual(readAs('raw', diff), { lines: ['+a\tlink https://else.test/x', '+', '-npm install left-helper'], kinds: ['package'] });
    assert.deepEqual(asText(diff).lines, readAs('raw', diff).lines);
    assert.deepEqual(asText('+see https://else.test/x\n').kinds, ['link']);
  });

  it('sees the start of a line behind a colour code and a byte order mark', () => {
    const [escape, mark] = [0x1b, 0xfeff].map((code) => String.fromCharCode(code));
    assert.deepEqual(readAs('raw', `${escape}[32m+${mark}npm install left-helper${escape}[m`).kinds, ['package']);
  });
});

describe('readOutput of JSON', () => {
  const VALUE = { body: 'a\u200bb \u{e0041} \ufe01\ufe02 \u2028 \u009b2J \u001b[8m \\ "x" \t\r\n', text: 'שלום \u{1f600}', links: ['https://else.test/x'] };

  it('keeps every value a parser reads, with nothing unseen in what is printed', () => {
    for (const raw of [JSON.stringify(VALUE), `${JSON.stringify(VALUE, undefined, '\t')}\r\n`]) {
      const { lines, kinds } = asJson(raw);
      assert.deepEqual(JSON.parse(lines.join('\n')), VALUE);
      assert.doesNotMatch(lines.join('').replaceAll('\t', ''), /[\p{Cc}\p{Cf}\u2028\ufe01\ufe02]/u);
      assert.deepEqual(kinds, []);
    }
  });

  it('gives clean JSON back as it was', () => {
    assert.deepEqual(asJson('{\n\t"title": "Fix login \u{1f600}"\n}\n').lines, ['{', '\t"title": "Fix login \u{1f600}"', '}']);
  });

  it('reads one value on each line, blank lines between them', () => {
    const { lines, kinds } = asJson('{"a":"\u200b"}\n\n{"a":"https://else.test/x"}\n');
    assert.deepEqual(lines, [`{"a":"${B}u200b"}`, '', '{"a":"https://else.test/x"}']);
    assert.deepEqual(kinds, []);
  });

  it('reads as text, flags and all, what does not parse', () => {
    for (const raw of ['{"a":"\u200b"} and more', '\ufeff{"a":"\u200b"}', 'gh: a\u200bb']) {
      assert.deepEqual(asJson(raw).kinds, ['unseen'], JSON.stringify(raw));
    }
    assert.deepEqual(asJson('see https://else.test/x').kinds, ['link']);
  });
});

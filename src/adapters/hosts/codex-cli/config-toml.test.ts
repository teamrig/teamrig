import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rootString, tomlEntries, tomlUnreadLines, withBooleanKey, withBooleanKeyInEach, withBooleanKeyWhereSet, withKeyValue, withoutKey, withStringsInRootList, type TomlEdit } from './config-toml.ts';

describe("Codex CLI's config.toml: strings added to a root list", () => {
  const KEY = 'project_doc_fallback_filenames';
  const add = (text: string, values: readonly string[] = ['CLAUDE.md', 'GEMINI.md']): TomlEdit => withStringsInRootList(text, KEY, values);

  it('writes the list into an empty file, and after the root keys of one without tables', () => {
    assert.deepEqual(add(''), { ok: true, text: `${KEY} = ["CLAUDE.md", "GEMINI.md"]\n` });
    assert.deepEqual(add('model = "m"\n'), { ok: true, text: `model = "m"\n${KEY} = ["CLAUDE.md", "GEMINI.md"]\n` });
  });

  it('puts a new list before the first table, so Codex reads it as a root key, every other line kept', () => {
    const text = ['model = "m"', '[features]', 'unified_exec_tty = false', '[projects."/p"]', 'trust_level = "trusted"', ''].join('\r\n');
    const expected = ['model = "m"', `${KEY} = ["CLAUDE.md"]`, '', '[features]', 'unified_exec_tty = false', '[projects."/p"]', 'trust_level = "trusted"', ''].join('\r\n');
    assert.deepEqual(add(text, ['CLAUDE.md']), { ok: true, text: expected });
  });

  it("adds only the missing names after the person's own, keeping their order and a trailing comment", () => {
    assert.deepEqual(add(`${KEY} = ['NOTES.md', "CLAUDE.md"] # mine\n`), { ok: true, text: `${KEY} = ["NOTES.md", "CLAUDE.md", "GEMINI.md"] # mine\n` });
  });

  it('changes nothing when every name is already in the list, nor for no names', () => {
    assert.deepEqual(add(`${KEY} = ["GEMINI.md", "CLAUDE.md"]\n`), { ok: true, text: undefined });
    assert.deepEqual(add('', []), { ok: true, text: undefined });
  });

  it("reads neither a table's same-named key nor one inside a multi-line string as the root list", () => {
    const text = ['note = """', `${KEY} = ["x"]`, '"""', '[profiles.p]', `${KEY} = ["y"]`].join('\n');
    const answer = add(text, ['CLAUDE.md']);
    assert.ok(answer.ok);
    assert.equal(answer.text, ['note = """', `${KEY} = ["x"]`, '"""', `${KEY} = ["CLAUDE.md"]`, '', '[profiles.p]', `${KEY} = ["y"]`].join('\n'));
  });

  it('refuses a list it cannot read on its line, writing nothing', () => {
    for (const value of ['[', '"CLAUDE.md"', '["a", 1]', '["a\\u0041"]', '["a" "b"]', '["a"] x']) {
      const answer = add(`${KEY} = ${value}\n`);
      assert.equal(answer.ok, false, value);
      assert.match(answer.ok ? '' : answer.problem, /cannot edit line by line.*add CLAUDE\.md, GEMINI\.md to it by hand/u);
    }
  });
});

function off(text: string): TomlEdit {
  return withBooleanKey(text, 'features', 'unified_exec_tty', false);
}

function edited(text: string): string {
  const answer = off(text);
  assert.ok(answer.ok, JSON.stringify(answer));
  assert.notEqual(answer.text, undefined, 'the text changes');
  return answer.text ?? '';
}

const TRUST = ['[hooks.state]', '"abc123" = { trusted = true }', ''].join('\n');

describe("Codex CLI's config.toml: one boolean key set by lines", () => {
  it('writes a new table into an empty or missing file', () => {
    assert.equal(edited(''), '[features]\nunified_exec_tty = false\n');
  });

  it("appends the table after the person's lines, keeping each of them and the hooks trust", () => {
    const text = ['# mine', 'model = "gpt-5"', '', TRUST].join('\n');
    assert.equal(edited(text), `${text}\n[features]\nunified_exec_tty = false\n`);
    assert.equal(edited('model = "gpt-5"'), 'model = "gpt-5"\n\n[features]\nunified_exec_tty = false\n');
  });

  it('adds the key right under an existing [features] header, other keys kept', () => {
    const text = ['model = "m"', '[features]', 'web_search = true', TRUST].join('\n');
    assert.equal(edited(text), ['model = "m"', '[features]', 'unified_exec_tty = false', 'web_search = true', TRUST].join('\n'));
  });

  it('turns the key off where it is on, keeping its indent and how its key was written', () => {
    assert.equal(edited('[features]\n  unified_exec_tty = true # on\n'), '[features]\n  unified_exec_tty = false\n');
    assert.equal(edited('[ features ]\n"unified_exec_tty"=true\n'), '[ features ]\n"unified_exec_tty" = false\n');
    assert.equal(edited('features.unified_exec_tty = true\n[other]\n'), 'features.unified_exec_tty = false\n[other]\n');
  });

  it('changes nothing when the key is already off', () => {
    assert.deepEqual(off('[features]\nunified_exec_tty = false\n'), { ok: true, text: undefined });
    assert.deepEqual(off('[features]\nunified_exec_tty = false # teamrig\n'), { ok: true, text: undefined });
    assert.deepEqual(off('features . unified_exec_tty = false\n'), { ok: true, text: undefined });
  });

  it('adds a root dotted key beside the root dotted keys already into the table, never a second table', () => {
    assert.equal(edited('features.web_search = true\n[other]\nx = 1\n'), 'features.web_search = true\nfeatures.unified_exec_tty = false\n[other]\nx = 1\n');
  });

  it('reads no key or header inside a multi-line string, nor a same-named key of another table', () => {
    const text = ['notes = """', '[features]', 'unified_exec_tty = false', '"""', '[profiles.x.features]', 'unified_exec_tty = true', ''].join('\n');
    assert.equal(edited(text), `${text}\n[features]\nunified_exec_tty = false\n`);
    assert.equal(edited("a = '''one line'''\n"), "a = '''one line'''\n\n[features]\nunified_exec_tty = false\n");
  });

  it('keeps the file\'s CRLF line ends', () => {
    assert.equal(edited('model = "m"\r\n'), 'model = "m"\r\n\r\n[features]\r\nunified_exec_tty = false\r\n');
  });

  it('skips an array of tables, so its keys never read as the table\'s', () => {
    assert.equal(edited('[[profiles]]\nfeatures.unified_exec_tty = false\n'), '[[profiles]]\nfeatures.unified_exec_tty = false\n\n[features]\nunified_exec_tty = false\n');
  });

  it('refuses an inline table, which it cannot add a key to line by line', () => {
    const answer = off('features = { web_search = true }\n');
    assert.equal(answer.ok, false);
    assert.match(answer.ok ? '' : answer.problem, /inline table.*set features\.unified_exec_tty = false in it by hand/);
  });
});

/** Whether a key's text after `=` is an empty list, a trailing comment aside. */
const EMPTY_LIST = (current: string): boolean => /^\[\s*\]\s*(?:#.*)?$/u.test(current.trim());

describe("Codex CLI's config.toml: one key set to any value by lines", () => {
  it('writes the value as given into a new table, under the header, or beside the root dotted keys', () => {
    assert.deepEqual(withKeyValue('', 'sandbox_workspace_write', 'writable_roots', '[]', EMPTY_LIST), { ok: true, text: '[sandbox_workspace_write]\nwritable_roots = []\n' });
    assert.deepEqual(withKeyValue('[s]\nx = 1\n', 's', 'roots', '[]', EMPTY_LIST), { ok: true, text: '[s]\nroots = []\nx = 1\n' });
    assert.deepEqual(withKeyValue('s.x = 1\n', 's', 'roots', '[]', EMPTY_LIST), { ok: true, text: 's.x = 1\ns.roots = []\n' });
  });

  it("replaces a value the check does not hold, keeping the key as written, and leaves one it holds", () => {
    assert.deepEqual(withKeyValue('[s]\n  "roots" = ["/a"] # mine\n', 's', 'roots', '[]', EMPTY_LIST), { ok: true, text: '[s]\n  "roots" = []\n' });
    assert.deepEqual(withKeyValue('[s]\nroots = [ ] # none\n', 's', 'roots', '[]', EMPTY_LIST), { ok: true, text: undefined });
  });

  it('refuses an inline table, naming the value to set by hand', () => {
    const answer = withKeyValue('s = { x = 1 }\n', 's', 'roots', '[]', EMPTY_LIST);
    assert.match(answer.ok ? '' : answer.problem, /inline table.*set s\.roots = \[\] in it by hand/);
  });
});

describe("Codex CLI's config.toml: one key taken out by lines", () => {
  it('takes out each line setting the key, under its header or as a root dotted key, every other line and the header kept', () => {
    assert.deepEqual(withoutKey('[s]\nroots = []\nx = 1\n', 's', 'roots'), { ok: true, text: '[s]\nx = 1\n' });
    assert.deepEqual(withoutKey('s.roots = []\nmodel = "m"\r\n', 's', 'roots'), { ok: true, text: 'model = "m"\r\n' });
  });

  it("changes nothing where no line sets it, nor for another table's same-named key or a line inside a multi-line string", () => {
    assert.deepEqual(withoutKey('[t]\nroots = []\n', 's', 'roots'), { ok: true, text: undefined });
    assert.deepEqual(withoutKey('note = """\n[s]\nroots = []\n"""\n', 's', 'roots'), { ok: true, text: undefined });
  });

  it('refuses an inline table that may hold the key, and passes one that cannot', () => {
    const answer = withoutKey('s = { roots = [] }\n', 's', 'roots');
    assert.match(answer.ok ? '' : answer.problem, /inline table that may hold roots.*by hand/);
    assert.deepEqual(withoutKey('s = { x = 1 }\n', 's', 'roots'), { ok: true, text: undefined });
  });
});

function profilesOff(text: string): TomlEdit {
  return withBooleanKeyInEach(text, 'profiles', 'features.unified_exec_tty', false);
}

function profilesEdited(text: string): string {
  const answer = profilesOff(text);
  assert.ok(answer.ok, JSON.stringify(answer));
  assert.notEqual(answer.text, undefined, 'the text changes');
  return answer.text ?? '';
}

describe("Codex CLI's config.toml: a boolean key set in each named profile", () => {
  it('turns the key off in every profile that turns it on, however the key is written', () => {
    const text = [
      '[features]',
      'unified_exec_tty = false',
      '[profiles.fast.features]',
      'unified_exec_tty = true # mine',
      '[profiles."deep work"]',
      'model = "m"',
      '  features.unified_exec_tty = true',
      'profiles.root.features.unified_exec_tty = true',
      TRUST,
    ].join('\n');
    assert.equal(
      profilesEdited(text),
      [
        '[features]',
        'unified_exec_tty = false',
        '[profiles.fast.features]',
        'unified_exec_tty = false',
        '[profiles."deep work"]',
        'model = "m"',
        '  features.unified_exec_tty = false',
        'profiles.root.features.unified_exec_tty = false',
        TRUST,
      ].join('\n'),
    );
  });

  it('adds nothing and changes nothing when no profile turns the key on', () => {
    for (const text of ['', '[profiles.fast]\nmodel = "m"\n', '[profiles.fast.features]\nunified_exec_tty = false\n', '[features]\nunified_exec_tty = true\n']) {
      assert.deepEqual(profilesOff(text), { ok: true, text: undefined }, text);
    }
  });

  it("leaves another table's same-named key, a key inside a multi-line string and an array of tables as they are", () => {
    const text = ['[other.fast.features]', 'unified_exec_tty = true', 'note = """', '[profiles.x.features]', 'unified_exec_tty = true', '"""', '[[profiles]]', 'features.unified_exec_tty = true', ''].join('\n');
    assert.deepEqual(profilesOff(text), { ok: true, text: undefined });
  });

  it('keeps the CRLF line ends', () => {
    assert.equal(profilesEdited('[profiles.a.features]\r\nunified_exec_tty = true\r\n'), '[profiles.a.features]\r\nunified_exec_tty = false\r\n');
  });

  it('refuses an inline table under the profiles that may hold the key, and passes one that cannot', () => {
    for (const text of ['[profiles.a]\nfeatures = { unified_exec_tty = true }\n', 'profiles = { a = { features = { unified_exec_tty = true } } }\n']) {
      const answer = profilesOff(text);
      assert.equal(answer.ok, false, text);
      assert.match(answer.ok ? '' : answer.problem, /inline table that may hold unified_exec_tty/u);
    }
    assert.deepEqual(profilesOff('[profiles.a]\nmodel_providers = { x = 1 }\n'), { ok: true, text: undefined });
  });

  it('refuses an inline table under the profiles that spans lines, as its key may sit on a later line (T5362)', () => {
    for (const text of ['[profiles.a]\nfeatures = {\n  unified_exec_tty = true,\n}\n', 'profiles = {\n  a = { features = { unified_exec_tty = true } },\n}\n']) {
      const answer = profilesOff(text);
      assert.equal(answer.ok, false, text);
      assert.match(answer.ok ? '' : answer.problem, /inline table that may hold unified_exec_tty/u);
    }
  });
});

function whereSetOff(text: string): TomlEdit {
  return withBooleanKeyWhereSet(text, 'features', 'unified_exec_tty', false);
}

describe("a Codex profile file's boolean key, set only where it is already written", () => {
  it('turns the key off under its table or as a root dotted key, keeping its indent and every other line', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['model = "m"\n[features]\n  unified_exec_tty = true # on\nweb_search = true\n', 'model = "m"\n[features]\n  unified_exec_tty = false\nweb_search = true\n'],
      ['features.unified_exec_tty = true\n[other]\n', 'features.unified_exec_tty = false\n[other]\n'],
      ['[features]\r\nunified_exec_tty = true\r\n', '[features]\r\nunified_exec_tty = false\r\n'],
    ];
    for (const [text, expected] of cases) {
      assert.deepEqual(whereSetOff(text), { ok: true, text: expected }, text);
    }
  });

  it('adds nothing where the key is not written, or already reads off, so the root setting stays the one in force', () => {
    for (const text of ['', 'model = "m"\n', '[features]\nweb_search = true\n', '[features]\nunified_exec_tty = false\n', 'features = { web_search = true }\n']) {
      assert.deepEqual(whereSetOff(text), { ok: true, text: undefined }, text);
    }
  });

  it('refuses an inline features table that may hold the key', () => {
    const answer = whereSetOff('features = { unified_exec_tty = true }\n');
    assert.equal(answer.ok, false);
    assert.match(answer.ok ? '' : answer.problem, /inline table that may hold unified_exec_tty.*set unified_exec_tty = false in it by hand/u);
  });

  it('refuses an inline features table that spans lines, as its key may sit on a later line (T5362)', () => {
    const answer = whereSetOff('features = {\n  unified_exec_tty = true,\n}\n');
    assert.equal(answer.ok, false);
    assert.match(answer.ok ? '' : answer.problem, /inline table that may hold unified_exec_tty/u);
  });

  it('reads an inline table as open past a nested close, a quoted brace, a commented one or an open string (T5362)', () => {
    for (const text of [
      'features = { a = { b = 1 },\n  unified_exec_tty = true,\n}\n',
      'features = { a = "}",\n  unified_exec_tty = true,\n}\n',
      "features = { a = '}',\n  unified_exec_tty = true,\n}\n",
      'features = { a = 1, # }\n  unified_exec_tty = true,\n}\n',
      'features = { a = "open,\n  unified_exec_tty = true,\n}\n',
    ]) {
      const answer = whereSetOff(text);
      assert.equal(answer.ok, false, text);
      assert.match(answer.ok ? '' : answer.problem, /inline table that may hold unified_exec_tty/u);
    }
  });

  it('passes an inline table closed on its line that does not name the key, nested or holding quoted braces (T5362)', () => {
    for (const text of ['features = { a = { b = 1 } }\n', 'features = { a = "{", b = \'{\' } # {\n', 'features = { a = "\\"{" }\n']) {
      assert.deepEqual(whereSetOff(text), { ok: true, text: undefined }, text);
    }
  });
});

describe("a TOML file's entries", () => {
  it('lists each table header and key line by its whole unquoted path, with a key line its value', () => {
    const text = ['top = 1', '[a."b"]', "c.'d' = { e = 2 }", '[[list]]', 'f = 3', ''].join('\r\n');
    assert.deepEqual(tomlEntries(text), [
      { path: 'top', value: '1' },
      { path: 'a.b', value: undefined },
      { path: 'a.b.c.d', value: '{ e = 2 }' },
      { path: '[[array]]', value: undefined },
      { path: '[[array]].f', value: '3' },
    ]);
  });

  it('skips the lines inside a multi-line string', () => {
    assert.deepEqual(tomlEntries(['s = """', '[x]', 'y = 1', '"""', 'z = 2'].join('\n')), [
      { path: 's', value: '"""' },
      { path: 'z', value: '2' },
    ]);
  });
});

describe("a TOML file's root string", () => {
  it('reads the first root line setting the key, quoted either way, with a trailing comment', () => {
    assert.equal(rootString('a = "x" # note\na = "y"\n', 'a'), 'x');
    assert.equal(rootString("a = 'x'\n", 'a'), 'x');
  });

  it('reads nothing for a key under a table, a value that is no plain string, or no key', () => {
    assert.equal(rootString('[t]\na = "x"\n', 'a'), undefined);
    assert.equal(rootString('a = 1\n', 'a'), undefined);
    assert.equal(rootString('a = "x\\ty"\n', 'a'), undefined);
    assert.equal(rootString('b = "x"\n', 'a'), undefined);
  });
});

describe("a TOML file's unread lines", () => {
  it("numbers the lines that are no header, key, blank, comment or multi-line string's inside", () => {
    const text = ['# note', '', 'roots = [', '  "/a",', ']', '["a]b"]', 's = """', 'not = a key', '"""', '[ok]', 'k = 1'].join('\n');
    assert.deepEqual(tomlUnreadLines(text), [4, 5, 6]);
  });

  it('finds none in a file it reads whole', () => {
    assert.deepEqual(tomlUnreadLines(['top = 1', '[a]', 'b = 2', '  # indented note', ''].join('\r\n')), []);
  });
});

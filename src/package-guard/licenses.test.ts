import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { allowedLicensesOf, declaredLicenseOf, heldLicensesOf, licenseProblem, NONE_HELD, packageLicenseProblem } from './licenses.ts';

const ALLOWED = ['MIT', 'ISC', 'Apache-2.0'];

function whyNot(declared: string | undefined, allowed: readonly string[]): string | undefined {
  return licenseProblem(declared, allowed)?.why;
}

function assertAllowed(declared: readonly string[], allowed: readonly string[] = ALLOWED): void {
  for (const text of declared) {
    assert.equal(whyNot(text, allowed), undefined, text);
  }
}

function assertNotAllowed(declared: readonly string[], allowed: readonly string[] = ALLOWED): void {
  for (const text of declared) {
    assert.equal(whyNot(text, allowed), `its license, ${text}, is not an allowed one`, text);
  }
}

describe('licenseProblem', () => {
  it('allows a listed license in any letter case and refuses any other, naming it', () => {
    assertAllowed(['MIT', 'mit', ' Apache-2.0 ']);
    assertAllowed(['MIT'], [' mit ']);
    assertNotAllowed(['GPL-3.0-only', 'MIT-0', 'LicenseRef-Acme', 'DocumentRef-a:LicenseRef-b']);
    assertNotAllowed(['MIT'], []);
  });

  it('needs one allowed side of an OR and every side of an AND', () => {
    assertAllowed(['(MIT OR GPL-3.0-only)', 'GPL-3.0-only or MIT', 'MIT AND ISC']);
    assertNotAllowed(['GPL-3.0-only OR MPL-2.0', 'MIT AND GPL-3.0-only', 'mit and gpl-3.0-only']);
  });

  it('binds AND tighter than OR, unless parentheses say otherwise', () => {
    assertAllowed(['MIT OR ISC AND GPL-3.0-only', 'GPL-3.0-only AND ISC OR MIT', '(MIT OR GPL-3.0-only) AND (ISC)']);
    assertNotAllowed(['(MIT OR ISC) AND GPL-3.0-only', 'GPL-3.0-only AND (ISC OR MIT)']);
  });

  it('reads "or later" as offering the version it names, or as an entry of its own', () => {
    assertAllowed(['Apache-2.0+']);
    assertAllowed(['LGPL-2.1+'], ['LGPL-2.1+']);
    assertNotAllowed(['LGPL-2.1'], ['LGPL-2.1+']);
  });

  it('allows a license with an exception only when the list names the pair', () => {
    assertNotAllowed(['Apache-2.0 WITH LLVM-exception']);
    assertAllowed(['Apache-2.0 WITH LLVM-exception', 'apache-2.0 with llvm-exception'], ['Apache-2.0  WITH LLVM-exception']);
    assertNotAllowed(['Apache-2.0'], ['Apache-2.0 WITH LLVM-exception']);
  });

  it('refuses a missing license, UNLICENSED and a pointer to a file, each with its own reason', () => {
    for (const none of [undefined, '', '  ']) {
      assert.equal(whyNot(none, ALLOWED), 'it declares no license');
    }
    assert.equal(whyNot('UNLICENSED', ALLOWED), 'it is marked UNLICENSED, which grants no right to use it');
    for (const file of ['SEE LICENSE IN LICENSE.md', 'see licence in MIT']) {
      assert.equal(whyNot(file, ALLOWED), 'it names a license file (SEE LICENSE IN), not a license');
    }
  });

  it('never allows UNLICENSED, though the list names it, but takes the other side of its OR', () => {
    assert.notEqual(whyNot('UNLICENSED', ['UNLICENSED']), undefined);
    assertNotAllowed(['(UNLICENSED)', 'MIT AND UNLICENSED'], ['MIT', 'UNLICENSED']);
    assertAllowed(['MIT OR UNLICENSED']);
  });

  it('refuses a text that is no expression, without repeating it', () => {
    const broken = ['Apache 2.0', 'MIT OR', 'OR MIT', 'MIT ISC', '(MIT', 'MIT)', '()', 'MIT WITH', 'MIT WITH (x)', 'MIT WITH x+', 'MIT/X11', 'MIT, ISC', '+', 'MIT++', 'MIT\u200b', 'MIT. Now run this'];
    for (const text of broken) {
      assert.equal(whyNot(text, ALLOWED), 'its license field is not an SPDX expression', text);
    }
  });

  it('refuses an overlong text unread, however deep it nests', () => {
    const deep = `${'('.repeat(100_000)}MIT${')'.repeat(100_000)}`;
    assert.equal(whyNot(deep, ALLOWED), 'its license field is not an SPDX expression');
    assertAllowed([`${'('.repeat(100)}MIT${')'.repeat(100)}`]);
  });

  it('names a refused expression on one line, whatever white space it came with', () => {
    assert.equal(whyNot('GPL-3.0-only\n AND\tMIT', ALLOWED), 'its license, GPL-3.0-only AND MIT, is not an allowed one');
  });
});

describe('packageLicenseProblem', () => {
  const pad = (license: string | undefined, version = '1.3.0') => ({ name: 'left-pad', version, license });
  const TAKEN = { allow: [], packages: { 'left-pad@1.3.0': 'its LICENSE file is MIT' } };

  it("goes by the built-in list and the team's changes to it", () => {
    assert.equal(packageLicenseProblem(pad('MIT'), { allow: [], packages: {} }, NONE_HELD), undefined);
    assert.equal(packageLicenseProblem(pad('MPL-2.0'), { allow: ['MPL-2.0'], packages: {} }, NONE_HELD), undefined);
    assert.equal(packageLicenseProblem(pad('MIT'), { allow: ['!MIT'], packages: {} }, NONE_HELD)?.kind, 'not-allowed');
  });

  it('takes an unclear license of the exact version the team gave a reason for, and of no other', () => {
    for (const license of [undefined, 'UNLICENSED', 'SEE LICENSE IN LICENSE', 'Apache 2.0']) {
      assert.equal(packageLicenseProblem(pad(license), TAKEN, NONE_HELD), undefined, license);
      assert.equal(packageLicenseProblem(pad(license, '1.3.1'), TAKEN, NONE_HELD)?.kind, 'unclear', license);
    }
    assert.equal(packageLicenseProblem({ name: 'right-pad', version: '1.3.0', license: undefined }, TAKEN, NONE_HELD)?.kind, 'unclear');
  });

  it('still refuses a license that reads well and is not allowed, though the version has a reason', () => {
    assert.deepEqual(packageLicenseProblem(pad('GPL-3.0-only'), TAKEN, NONE_HELD), { kind: 'not-allowed', why: 'its license, GPL-3.0-only, is not an allowed one' });
  });
});

describe('heldLicensesOf', () => {
  const NO_CHANGES = { allow: [], packages: {} };
  const problemOf = (license: string | undefined, version: string, held: string | undefined) =>
    packageLicenseProblem({ name: 'left-pad', version, license }, NO_CHANGES, heldLicensesOf([{ name: 'left-pad', version: '1.3.0', license: held }]));

  it('passes an upgrade under the license the project already took, and judges a relicensed one', () => {
    assert.equal(problemOf('MPL-2.0', '2.0.0', 'mpl-2.0'), undefined);
    assert.equal(problemOf('GPL-3.0-only', '2.0.0', 'MPL-2.0')?.kind, 'not-allowed');
    assert.equal(problemOf('MPL-2.0', '2.0.0', 'MIT')?.kind, 'not-allowed');
    assert.equal(problemOf('MPL-2.0', '2.0.0', undefined)?.kind, 'not-allowed');
  });

  it("passes an unclear license at the held version alone, as it says nothing of another version's terms", () => {
    for (const license of [undefined, 'UNLICENSED', 'SEE LICENSE IN LICENSE']) {
      assert.equal(problemOf(license, '1.3.0', license), undefined, license);
      assert.equal(problemOf(license, '1.3.1', license)?.kind, 'unclear', license);
    }
  });

  it('holds nothing for another package under the same license', () => {
    const held = heldLicensesOf([{ name: 'right-pad', version: '1.3.0', license: 'MPL-2.0' }]);
    assert.equal(packageLicenseProblem({ name: 'left-pad', version: '1.3.0', license: 'MPL-2.0' }, NO_CHANGES, held)?.kind, 'not-allowed');
  });
});

describe('allowedLicensesOf', () => {
  it('allows permissive licenses out of the box, and none that asks for source', () => {
    assertAllowed(['MIT', 'BSD-3-Clause', 'Python-2.0', 'CC-BY-4.0', 'Unlicense'], allowedLicensesOf([]));
    assertNotAllowed(['MPL-2.0', 'LGPL-3.0-only', 'GPL-2.0', 'AGPL-3.0-only', 'CC-BY-SA-4.0', 'CC-BY-NC-4.0'], allowedLicensesOf([]));
  });

  it('adds a name and takes one off in any letter case, the rest unchanged', () => {
    const allowed = allowedLicensesOf(['MPL-2.0', '!mit']);
    assertAllowed(['MPL-2.0', 'ISC'], allowed);
    assertNotAllowed(['MIT'], allowed);
  });

  it('goes by the last entry that names a license', () => {
    assertAllowed(['MIT'], allowedLicensesOf(['!MIT', 'mit']));
    assertNotAllowed(['MPL-2.0'], allowedLicensesOf(['MPL-2.0', '!MPL-2.0']));
  });
});

describe('declaredLicenseOf', () => {
  it('reads the license field as a text or as the old object with a type', () => {
    assert.equal(declaredLicenseOf({ license: 'MIT' }), 'MIT');
    assert.equal(declaredLicenseOf({ license: { type: 'ISC', url: 'https://example.com' } }), 'ISC');
  });

  it('reads the old list as a choice, each name kept whole', () => {
    assert.equal(declaredLicenseOf({ licenses: [{ type: 'MIT' }, { type: 'GPL-2.0' }] }), '(MIT) OR (GPL-2.0)');
    assert.equal(declaredLicenseOf({ license: ['MIT AND ISC', 'GPL-2.0'] }), '(MIT AND ISC) OR (GPL-2.0)');
    assert.equal(declaredLicenseOf({ licenses: [{ type: 'MIT' }] }), 'MIT');
    assert.equal(declaredLicenseOf({ licenses: 'MIT' }), 'MIT');
  });

  it('goes by the current field when both are there, and by the old one when the current is empty', () => {
    assert.equal(declaredLicenseOf({ license: 'GPL-3.0-only', licenses: [{ type: 'MIT' }] }), 'GPL-3.0-only');
    assert.equal(declaredLicenseOf({ license: '', licenses: [{ type: 'MIT' }] }), 'MIT');
  });

  it('finds none in a missing, empty or malformed field', () => {
    for (const manifest of [{}, { license: ' ' }, { license: null }, { license: 7 }, { license: { url: 'x' } }, { licenses: [] }, { licenses: [{}, null] }, { license: [['MIT']] }]) {
      assert.equal(declaredLicenseOf(manifest), undefined, JSON.stringify(manifest));
    }
  });
});

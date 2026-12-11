import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installStateOf, type InstallReading } from './install-state.ts';

const LINES = ['[teamrig app] pushes go to the team remote', '[teamrig app] deploys run through the queue'];
const RULES = ['Bash(teamrig list *)', 'Bash(teamrig show *)'];

/** A machine where install ran and nothing changed since. */
const INSTALLED: InstallReading = { wantedLines: LINES, heldLines: LINES, missingRules: [], wantedRules: RULES.length, owned: RULES, allow: ['Bash(ls)', ...RULES] };

describe('installStateOf', () => {
  it('reads installed when the lines and the allow rules are there, stale lines too (AUTOMODE-STALE says those)', () => {
    assert.deepEqual(installStateOf(INSTALLED), { kind: 'installed' });
    assert.deepEqual(installStateOf({ ...INSTALLED, heldLines: ['[teamrig app] an older line'] }), { kind: 'installed' });
  });

  it('reads wiped when the record names rules teamrig wrote and the file holds none of them nor any line (T6902)', () => {
    const rewritten: InstallReading = { ...INSTALLED, heldLines: [], missingRules: RULES, allow: ['Bash(ls)'] };
    assert.deepEqual(installStateOf(rewritten), { kind: 'wiped', lostRules: RULES.length });
  });

  it('reads missing on a machine install never ran on, with what is absent', () => {
    const never: InstallReading = { ...INSTALLED, heldLines: [], missingRules: RULES, owned: [], allow: [] };
    assert.deepEqual(installStateOf(never), { kind: 'missing', missingRules: RULES.length, missingLines: true });
  });

  it('reads missing, not wiped, when part is gone: only the lines, or only some rules', () => {
    assert.deepEqual(installStateOf({ ...INSTALLED, heldLines: [] }), { kind: 'missing', missingRules: 0, missingLines: true });
    const [first = ''] = RULES;
    const partly: InstallReading = { ...INSTALLED, missingRules: [first], allow: RULES.filter((rule) => rule !== first) };
    assert.deepEqual(installStateOf(partly), { kind: 'missing', missingRules: 1, missingLines: false });
  });

  it('reads installed on a host where install writes nothing: no routes setting and no synced rules', () => {
    assert.deepEqual(installStateOf({ wantedLines: [], heldLines: [], missingRules: [], wantedRules: 0, owned: [], allow: [] }), { kind: 'installed' });
  });
});

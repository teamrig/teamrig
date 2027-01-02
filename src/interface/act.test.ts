import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ACT_ITEMS_MAX, ACT_TEXT_MAX, actAnswer, ACTOR_FLAGS, readAct } from './act.ts';
import { INTERFACE_MAJOR, INTERFACE_MINOR, INTERFACE_VERSION } from './version.ts';

const ACT = {
  interface: INTERFACE_VERSION,
  message: 'act',
  id: 'q3Jc0r8mS1uXv5Yw7Zb2Kd',
  at: '2027-01-01T14:05:00.000Z',
  command: 'set',
  args: { positionals: ['T12'], flags: { status: 'done', note: 'a "quoted" line; not a shell' }, switches: ['ready'] },
  on: [{ kind: 'task', id: 'T12', revision: 'r7' }],
};

/** The problem line `change` makes of the good act. */
function problemOf(change: Readonly<Record<string, unknown>>): string {
  const read = readAct({ ...ACT, ...change });
  assert.ok('problem' in read, `taken: ${JSON.stringify(change)}`);
  return read.problem;
}

describe('reading an act', () => {
  it('takes a command name with typed arguments, as it came through JSON', () => {
    const sent: unknown = JSON.parse(JSON.stringify(ACT));
    assert.deepEqual(readAct(sent), { act: ACT });
  });

  it('takes an act on nothing, a group command, an older minor and a UUID', () => {
    for (const change of [{ on: [] }, { command: 'inbox add' }, { interface: `${INTERFACE_MAJOR}.0` }, { id: '3f0c1d5e-8f4a-4c57-9a55-0d4b2f6f7a10' }]) {
      assert.deepEqual(readAct({ ...ACT, ...change }), { act: { ...ACT, ...change } });
    }
  });

  it('refuses an actor, as a field or as a flag', () => {
    for (const field of ['actor', 'by', 'session']) {
      assert.match(problemOf({ [field]: 'lead' }), /^an act holds only /);
    }
    for (const flag of ACTOR_FLAGS) {
      assert.match(problemOf({ args: { ...ACT.args, flags: { [flag]: 'lead' } } }), /^who acts comes from the channel/);
      assert.match(problemOf({ args: { ...ACT.args, switches: [flag] } }), /^who acts comes from the channel/);
    }
  });

  it('refuses a positional that a command line would read as a flag', () => {
    for (const positionals of [['T12', '--session', 'lead'], ['--team'], ['--'], ['-h']]) {
      assert.match(problemOf({ args: { ...ACT.args, positionals } }), /^a text has /);
    }
  });

  it('refuses a flag value that a command line would read as the next flag, and takes one dash', () => {
    for (const note of ['--session', '--', '--team other']) {
      assert.match(problemOf({ args: { ...ACT.args, flags: { note } } }), /^a text has /);
    }
    const args = { ...ACT.args, flags: { note: '- one\n- two\t--session lead' } };
    assert.deepEqual(readAct({ ...ACT, args }), { act: { ...ACT, args } });
  });

  it('refuses a control character, and a text past the bound, counted in characters', () => {
    for (const code of [0, 7, 13, 27, 127, 155]) {
      const text = `a${String.fromCharCode(code)}b`;
      assert.match(problemOf({ args: { ...ACT.args, positionals: [text] } }), /^a text has /);
      assert.match(problemOf({ args: { ...ACT.args, flags: { note: text } } }), /^a text has /);
    }
    const args = { ...ACT.args, flags: { note: '😀'.repeat(ACT_TEXT_MAX) } };
    assert.deepEqual(readAct({ ...ACT, args }), { act: { ...ACT, args } });
    assert.match(problemOf({ args: { ...ACT.args, flags: { note: 'x'.repeat(ACT_TEXT_MAX + 1) } } }), /^a text has /);
    assert.match(problemOf({ args: { ...ACT.args, positionals: ['x'.repeat(ACT_TEXT_MAX + 1)] } }), /^a text has /);
  });

  it('refuses a command line in place of a command name', () => {
    for (const command of ['set T12 --status done', 'set; ls', './set', 'set\nadd', 'Set', '', ['set'], null]) {
      assert.equal(problemOf({ command }), 'command is the words of one teamrig command');
    }
    assert.match(problemOf({ args: { ...ACT.args, rest: ['npm', 'test'] } }), /^args holds /);
  });

  it('refuses arguments of another type, too many, or given twice', () => {
    const many = Array.from({ length: ACT_ITEMS_MAX + 1 }, () => 'x');
    for (const args of [undefined, [], {}, { ...ACT.args, positionals: [1] }, { ...ACT.args, flags: { status: 1 } }, { ...ACT.args, switches: 'ready' }, { ...ACT.args, positionals: many }]) {
      assert.match(problemOf({ args }), /^args holds /);
    }
    for (const args of [{ ...ACT.args, flags: { '--status': 'done' } }, { ...ACT.args, switches: ['ready', 'ready'] }, { ...ACT.args, switches: ['status'] }]) {
      assert.match(problemOf({ args }), /^a flag or switch goes by its name/);
    }
  });

  it('refuses a flag named as the prototype, which JSON can hold as an own key', () => {
    const flags: unknown = JSON.parse('{"__proto__":"x"}');
    assert.match(problemOf({ args: { ...ACT.args, flags } }), /^a flag or switch goes by its name/);
  });

  it('refuses a short or odd id, and a time that is no instant', () => {
    for (const id of ['short', 'x'.repeat(65), 'q3Jc0r8mS1uXv5Yw7Zb2K/', 7]) {
      assert.match(problemOf({ id }), /^id is /);
    }
    for (const at of ['2027-01-01', '2027-01-01T14:05:00.000+02:00', '2027-13-01T14:05:00.000Z', 0]) {
      assert.match(problemOf({ at }), /^at is /);
    }
  });

  it('refuses a thing with no revision, an id of another kind, an unknown kind, or named twice', () => {
    const [thing] = ACT.on;
    for (const on of [
      undefined,
      [{ kind: 'task', id: 'T12' }],
      [{ ...thing, id: 'M3' }],
      [{ ...thing, kind: 'toString' }],
      [{ ...thing, title: 'x' }],
      [thing, { ...thing, revision: 'r8' }],
    ]) {
      assert.match(problemOf({ on }), /^on is a list /);
    }
  });

  it('refuses an interface this core does not serve, saying which it does', () => {
    assert.match(problemOf({ interface: `${INTERFACE_MAJOR}.${INTERFACE_MINOR + 1}` }), /is newer than .*update teamrig$/);
    assert.match(problemOf({ interface: undefined }), /^interface is /);
    assert.equal(problemOf({ message: 'read' }), 'message is act');
  });

  it('refuses what is no object, and repeats nothing of what was sent', () => {
    for (const value of [null, 'set', [ACT], 1]) {
      assert.deepEqual(readAct(value), { problem: 'an act is a JSON object' });
    }
    assert.ok(!problemOf({ command: 'hunter2 --now' }).includes('hunter2'));
  });
});

describe('the answer to an act', () => {
  it('carries the result of the run, what moved, why nothing ran, why the run is not vouched for, or that its result was lost', () => {
    const head = { interface: INTERFACE_VERSION, message: 'act-answer', id: ACT.id };
    assert.deepEqual(actAnswer(ACT.id, { outcome: 'ran', exit: 0, out: ['T12 done'], err: [] }), { ...head, outcome: 'ran', exit: 0, out: ['T12 done'], err: [] });
    const moved = [{ kind: 'task', id: 'T12', revision: 'r8' }, { kind: 'meeting', id: 'M3', revision: null }] as const;
    assert.deepEqual(actAnswer(ACT.id, { outcome: 'moved', moved }), { ...head, outcome: 'moved', moved });
    const reason = 'the command never checked what the act is on, so the act may have taken effect';
    assert.deepEqual(actAnswer(ACT.id, { outcome: 'failed', reason }), { ...head, outcome: 'failed', reason });
    assert.deepEqual(actAnswer(ACT.id, { outcome: 'unknown' }), { ...head, outcome: 'unknown' });
    assert.deepEqual(actAnswer(null, { outcome: 'refused', refusal: 'invalid', reason: 'an act is a JSON object' }), {
      ...head,
      id: null,
      outcome: 'refused',
      refusal: 'invalid',
      reason: 'an act is a JSON object',
    });
  });
});

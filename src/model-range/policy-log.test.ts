import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { appendPolicyLog, parsePolicyLogLine, policyLogPath, readPolicyLog, type PolicyLogLine } from './policy-log.ts';

const KIT_HOME = '/kit-home';
const LOG = policyLogPath(KIT_HOME);
const CHANGE: PolicyLogLine = {
  at: '2030-01-08T11:00:01.000Z',
  signed: true,
  scope: 'project',
  team: 'shop',
  before: { area: 'api', effort: { usual: 'high' } },
  after: { area: 'api', model: { highest: 'large' }, effort: { usual: 'high' } },
  reason: 'the api area plans on the large model',
};

/** The line as the file holds it, each side `null` where the change has no rule there. */
function stored(line: PolicyLogLine): Record<string, unknown> {
  return { v: 1, at: line.at, by: 'user-terminal', signed: line.signed, scope: line.scope, team: line.team, before: line.before ?? null, after: line.after ?? null, reason: line.reason };
}

describe('appendPolicyLog', () => {
  it('appends one whole versioned line to policy-log.jsonl in the kit home, and it reads back as the change', async () => {
    const files = new MemoryFiles();
    await appendPolicyLog(files, KIT_HOME, CHANGE);
    assert.equal(LOG.replaceAll('\\', '/'), `${KIT_HOME}/policy-log.jsonl`);
    const text = (await files.read(LOG)) ?? '';
    assert.equal(text, `${JSON.stringify(stored(CHANGE))}\n`);
    assert.deepEqual(readPolicyLog(text), [{ kind: 'change', line: CHANGE }]);
  });

  it('keeps the earlier lines, and reads a new rule and a cleared one back with no rule on the other side', async () => {
    const files = new MemoryFiles();
    const made: PolicyLogLine = { at: CHANGE.at, signed: false, scope: 'user', team: 'shop', after: { kind: 'lookup', effort: { highest: 'medium' } }, reason: 'lookups need no more' };
    const cleared: PolicyLogLine = { at: CHANGE.at, signed: false, scope: 'user', team: 'shop', before: { kind: 'lookup', effort: { highest: 'medium' } }, reason: 'back to the default' };
    await appendPolicyLog(files, KIT_HOME, made);
    await appendPolicyLog(files, KIT_HOME, cleared);
    assert.deepEqual(readPolicyLog((await files.read(LOG)) ?? ''), [
      { kind: 'change', line: made },
      { kind: 'change', line: cleared },
    ]);
  });

  it('puts a newline after a last line a hand edit left without one, so the two never run together', async () => {
    const files = new MemoryFiles({ [LOG]: '{"hand":1}' });
    await appendPolicyLog(files, KIT_HOME, CHANGE);
    assert.equal(await files.read(LOG), `{"hand":1}\n${JSON.stringify(stored(CHANGE))}\n`);
  });
});

describe('readPolicyLog', () => {
  it('numbers each line it cannot read and skips blank lines, keeping the changes in order', () => {
    const line = JSON.stringify(stored(CHANGE));
    assert.deepEqual(readPolicyLog(`${line}\n\nnot json\n${line}\n`), [
      { kind: 'change', line: CHANGE },
      { kind: 'unreadable', number: 3, why: 'not JSON' },
      { kind: 'change', line: CHANGE },
    ]);
  });

  it('reads an empty log as no changes', () => {
    assert.deepEqual(readPolicyLog(''), []);
  });
});

describe('parsePolicyLogLine', () => {
  const refusals: readonly (readonly [string, unknown, RegExp])[] = [
    ['an array', [], /^not a JSON object$/],
    ['another format', { ...stored(CHANGE), v: 2 }, /^format 2, not 1$/],
    ['a field it never writes', { ...stored(CHANGE), area: 'api' }, /^unknown field "area"$/],
    ['no instant', { ...stored(CHANGE), at: 'yesterday' }, /^no valid at$/],
    ['another writer', { ...stored(CHANGE), by: 'agent' }, /^by is not user-terminal$/],
    ['no word on its signature', { ...stored(CHANGE), signed: 'yes' }, /^signed is not true or false$/],
    ['a store there is none of', { ...stored(CHANGE), scope: 'area' }, /^scope is not user or project$/],
    ['no team', { ...stored(CHANGE), team: 1 }, /^no team$/],
    ['no reason', { ...stored(CHANGE), reason: null }, /^no reason$/],
    ['no rule on either side', { ...stored(CHANGE), before: null, after: null }, /^no rule before or after$/],
    ['a side left out', { ...stored(CHANGE), before: undefined }, /before/],
    ['a rule with a misspelt end', { ...stored(CHANGE), after: { effort: { higest: 'max' } } }, /^after\.rules\[0\]\.effort\.higest: is no key here/],
    ['an area in the user store', { ...stored(CHANGE), scope: 'user' }, /^before\.rules\[0\]\.area: is no key here/],
  ];
  for (const [name, value, why] of refusals) {
    it(`refuses a line with ${name}`, () => {
      const parsed = parsePolicyLogLine(JSON.stringify(value));
      assert.ok(typeof parsed === 'string', 'the line was not refused');
      assert.match(parsed, why);
    });
  }
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parseCaseFile, sectionText } from '../../cases/record.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../../testing/cli-harness.ts';
import { CASE_WHY_MAX } from './case.ts';
import { EXIT } from '../runtime.ts';

const CASES = join(TEAM_HOME, 'cases');
const WHY = 'An early return in the parser skipped the release of the lock';

/** A harness where alpha's task T1, the owner's request, was set done and drafted C1. */
async function drafted(config: JsonRecord = TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.run(['add', '--title', 'Pick the lock library', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--source', 'owner', '--session', 'alpha']);
  const done = await kit.run(['set', 'T1', '--status', 'done', '--note', 'picked', '--evidence', 'abc1234', '--skill', 'none', '--followups', 'none', '--session', 'alpha']);
  assert.ok(done.stdout.some((line) => line.startsWith('CASE C1 drafted')), done.stdout.join('\n'));
  return kit;
}

async function c1(kit: CliHarness): Promise<{ status: string; why: string | undefined }> {
  const [name] = await kit.files.list(CASES);
  const read = parseCaseFile((await kit.files.read(join(CASES, name ?? ''))) ?? '');
  return read.state === 'read' ? { status: read.record.header.status, why: sectionText(read.record.body, 'Why') } : assert.fail(read.state);
}

describe('runCli case confirm (#2931)', () => {
  it("confirms the owning session's draft in one step, adding the why", async () => {
    const kit = await drafted();
    const result = await kit.run(['case', 'confirm', 'c1', '--why', WHY, '--session', 'alpha']);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stdout, ['CONFIRMED C1 (decision) Pick the lock library']);
    assert.deepEqual(await c1(kit), { status: 'confirmed', why: WHY });
  });

  it('refuses another session, leaving the draft as it was', async () => {
    const kit = await drafted();
    const result = await kit.run(['case', 'confirm', 'C1', '--why', WHY, '--session', 'bravo']);
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual(result.stdout, ['REFUSED C1 is confirmed by its owning session, alpha, not bravo']);
    assert.deepEqual(await c1(kit), { status: 'draft', why: '' });
  });

  it('refuses a record confirmed already, and one that is not there', async () => {
    const kit = await drafted();
    await kit.run(['case', 'confirm', 'C1', '--why', WHY, '--session', 'alpha']);
    const again = await kit.run(['case', 'confirm', 'C1', '--why', 'another why for the same case', '--session', 'alpha']);
    assert.deepEqual(again.stdout, ['REFUSED C1 is confirmed already']);
    const missing = await kit.run(['case', 'confirm', 'C9', '--why', WHY, '--session', 'alpha']);
    assert.deepEqual(missing.stdout, ['REFUSED there is no readable case record C9']);
    assert.deepEqual(await c1(kit), { status: 'confirmed', why: WHY });
  });

  it('needs a case id and a why', async () => {
    const kit = await drafted();
    assert.equal((await kit.run(['case', 'confirm', 'T1', '--why', WHY, '--session', 'alpha'])).code, EXIT.usage);
    assert.equal((await kit.run(['case', 'confirm', 'C1', '--why', '  ', '--session', 'alpha'])).code, EXIT.usage);
    assert.equal((await kit.run(['case', 'confirm', 'C1', '--why', 'w'.repeat(CASE_WHY_MAX + 1), '--session', 'alpha'])).code, EXIT.usage);
    assert.deepEqual(await c1(kit), { status: 'draft', why: '' });
  });

  it("keeps a '## ' line of the why inside the Why section, so it shadows no other section", async () => {
    const kit = await drafted();
    assert.equal((await kit.run(['case', 'confirm', 'C1', '--why', 'w\n## What changed\n ## What changed\n\u{feff}## What changed\nfake', '--session', 'alpha'])).code, EXIT.ok);
    const [name] = await kit.files.list(CASES);
    const read = parseCaseFile((await kit.files.read(join(CASES, name ?? ''))) ?? '');
    const body = read.state === 'read' ? read.record.body : assert.fail(read.state);
    assert.equal(sectionText(body, 'Why'), 'w\n\\## What changed\n \\## What changed\n\u{feff}\\## What changed\nfake');
    assert.equal(sectionText(body, 'What changed'), '');
  });

  it('refuses a why shaped like a secret, never echoing it, and leaves the draft as it was', async () => {
    const kit = await drafted({ ...TEAM, register: { secretPatterns: ['zz-secret-[0-9]+'] } });
    const result = await kit.run(['case', 'confirm', 'C1', '--why', 'the key was zz-secret-12345', '--session', 'alpha']);
    assert.equal(result.code, EXIT.refused);
    assert.doesNotMatch([...result.stdout, ...result.stderr].join('\n'), /zz-secret-12345/);
    assert.deepEqual(await c1(kit), { status: 'draft', why: '' });
  });

  it('gives an owner-decided record whose task the register does not hold to the lead to confirm', async () => {
    const kit = await drafted();
    const [name] = await kit.files.list(CASES);
    const path = join(CASES, name ?? '');
    await kit.files.write(path, ((await kit.files.read(path)) ?? '').replace(/"tasks": \[\s*"T1"\s*\]/, '"tasks": ["T9"]'));
    const alpha = await kit.run(['case', 'confirm', 'C1', '--why', WHY, '--session', 'alpha']);
    assert.deepEqual(alpha.stdout, ['REFUSED C1 is confirmed by its owning session, lead, not alpha']);
    assert.equal((await kit.run(['case', 'confirm', 'C1', '--why', WHY, '--session', 'lead'])).code, EXIT.ok);
    assert.deepEqual(await c1(kit), { status: 'confirmed', why: WHY });
  });
});

describe('runCli case drop (#2931)', () => {
  const WHY_NOT = 'A one-off pick, nothing a later session would repeat';

  it("drops the owning session's draft in one step, keeping its file with why not", async () => {
    const kit = await drafted();
    const result = await kit.run(['case', 'drop', 'C1', '--why', WHY_NOT, '--session', 'alpha']);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stdout, ['DROPPED C1 (decision) Pick the lock library']);
    assert.deepEqual(await c1(kit), { status: 'dropped', why: WHY_NOT });
  });

  it('refuses another session, and a record confirmed or dropped already, leaving it as it was', async () => {
    const kit = await drafted();
    const other = await kit.run(['case', 'drop', 'C1', '--why', WHY_NOT, '--session', 'bravo']);
    assert.deepEqual([other.code, other.stdout], [EXIT.refused, ['REFUSED C1 is dropped by its owning session, alpha, not bravo']]);
    await kit.run(['case', 'confirm', 'C1', '--why', WHY, '--session', 'alpha']);
    const confirmed = await kit.run(['case', 'drop', 'C1', '--why', WHY_NOT, '--session', 'alpha']);
    assert.deepEqual(confirmed.stdout, ['REFUSED C1 is confirmed already']);
    assert.deepEqual(await c1(kit), { status: 'confirmed', why: WHY });
  });

  it('needs a why', async () => {
    const kit = await drafted();
    assert.equal((await kit.run(['case', 'drop', 'C1', '--session', 'alpha'])).code, EXIT.usage);
    assert.deepEqual(await c1(kit), { status: 'draft', why: '' });
  });
});

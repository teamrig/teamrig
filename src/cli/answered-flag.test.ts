import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MS_PER_MINUTE } from '../core/time.ts';
import { CliHarness } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

/** Runs a command that must pass. */
async function step(kit: CliHarness, ...args: string[]): Promise<void> {
  const result = await kit.run(args);
  assert.equal(result.code, EXIT.ok, [...args, ...result.stdout, ...result.stderr].join(' '));
}

/** The harness where alpha's T1 waits on the lead's decision from the harness's start. */
async function asking(): Promise<CliHarness> {
  const kit = new CliHarness();
  await step(kit, 'add', '--title', 'Ship the chart', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha');
  await step(kit, 'set', 'T1', '--status', 'in-progress', '--session', 'alpha');
  await step(kit, 'set', 'T1', '--status', 'waiting', '--waits', 'decision:lead', '--note', 'option 1 or 2', '--session', 'alpha');
  return kit;
}

async function answeredLines(kit: CliHarness): Promise<string[]> {
  const checked = await kit.run(['check', '--all', '--session', 'lead']);
  assert.equal(checked.code, EXIT.ok, checked.stderr.join('\n'));
  return checked.stdout.filter((line) => line.startsWith('ANSWERED?'));
}

describe('runCli: ANSWERED? (T6311)', () => {
  it("flags the wait once its party posts a line naming the task to the owner's inbox, and moves nothing", async () => {
    const kit = await asking();
    assert.deepEqual(await answeredLines(kit), []);
    kit.clock.advance(MS_PER_MINUTE);
    await step(kit, 'inbox', 'add', '--to', 'alpha', '--text', 'T1: go with option 2', '--session', 'lead');
    const lines = await answeredLines(kit);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0] ?? '', /lead posted a line naming it .* T1 waiting,/);
  });

  it("raises nothing for a line from someone else or naming another task", async () => {
    const kit = await asking();
    await step(kit, 'inbox', 'add', '--to', 'alpha', '--text', 'T1: looks fine to me', '--session', 'bravo');
    await step(kit, 'inbox', 'add', '--to', 'alpha', '--text', 'T12: go', '--session', 'lead');
    assert.deepEqual(await answeredLines(kit), []);
  });
});

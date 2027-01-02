import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { HostSource } from '../composition/host-ports.ts';
import type { JsonRecord } from '../core/guards.ts';
import { ENV } from '../core/home.ts';
import { APP, bash, CLAUDE_SESSION, CliHarness, decisionOf, KIT, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import type { HookBridge } from '../ports/host/index.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { SHIPPED_HOST, testHooks } from '../testing/host.ts';
import { EXIT } from './runtime.ts';

/** Asks refused, with bravo the team's security reviewer. */
const TRIAGED: JsonRecord = { ...TEAM, roles: { lead: 'lead', securityReviewer: 'bravo' }, prompts: { hookAsks: 'refuse' } };
const AS_ALPHA = { env: { [ENV.session]: 'alpha' } };
const FORCE_PUSH = bash('git push --force origin main');

/**
 * The shipped host with a bridge like one whose input names no event: it reads an input only for the event a hook's
 * `--host-event` names. With `readable` false it reads none, and says so to the input gate.
 */
function hostReading(readable: boolean): HostSource {
  const shipped = testHooks();
  const hooks: HookBridge = {
    parse: (raw, hostEvent) => (readable && hostEvent !== undefined ? shipped.parse(raw, hostEvent) : undefined),
    unreadable: () => (readable ? undefined : 'no call'),
    reply: (on, reply) => shipped.reply(on, reply),
    titleSwitch: shipped.titleSwitch,
  };
  return (given) => ({ ...SHIPPED_HOST(given), hooks });
}

function inboxOf(kit: CliHarness, id: string): string {
  return kit.files.get(join(TEAM_HOME, 'state', 'inbox', `${id}.md`)) ?? '';
}

function refusalLines(kit: CliHarness, id: string): readonly string[] {
  return inboxOf(kit, id)
    .split('\n')
    .filter((line) => line.includes('Hook refusal to triage'));
}

/** A harness where alpha has T1 in progress. */
async function working(config: JsonRecord = TRIAGED): Promise<CliHarness> {
  const kit = new CliHarness(config);
  const added = await kit.run(['add', '--title', 'Ship the release', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'lead']);
  assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
  const started = await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha']);
  assert.equal(started.code, EXIT.ok, started.stderr.join('\n'));
  return kit;
}

describe('runCli: a hook refusal goes to the security reviewer', () => {
  it('posts one silent line naming the session, its task, the command and the reason, the refusal unchanged', async () => {
    const kit = await working();
    const result = await kit.run(['hook', 'push-guard'], { ...AS_ALPHA, stdin: FORCE_PUSH });
    assert.equal(decisionOf(result), 'deny');
    assert.equal(result.stdout.length, 1);
    const lines = refusalLines(kit, 'bravo');
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /teamrig: Hook refusal to triage: alpha \(T1\) had a Bash call refused before it ran: git push --force origin main\. Reason: \S/);
    assert.match(lines[0] ?? '', /raise with lead whether the guard rule or the session guideline changes\.$/);
    assert.equal(refusalLines(kit, 'alpha').length, 0);
  });

  it('posts no line in a run that may not act once, and one in the run that may (T7732)', async () => {
    const kit = await working();
    let asked = 0;
    const mayActOnce = (): boolean => {
      asked += 1;
      return false;
    };
    assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { ...AS_ALPHA, stdin: FORCE_PUSH, mayActOnce })), 'deny');
    assert.equal(asked, 1);
    assert.deepEqual(refusalLines(kit, 'bravo'), []);

    assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { ...AS_ALPHA, stdin: FORCE_PUSH })), 'deny');
    assert.equal(refusalLines(kit, 'bravo').length, 1);
  });

  it('posts a refused permission prompt too', async () => {
    const kit = await working();
    const request = JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: CLAUDE_SESSION, cwd: APP, tool_name: 'Bash', tool_input: { command: 'make deploy' } });
    const result = await kit.run(['hook', 'prompt-refuse'], { ...AS_ALPHA, stdin: request });
    assert.equal(result.stdout.length, 1);
    assert.match(refusalLines(kit, 'bravo')[0] ?? '', /alpha \(T1\) had a Bash call refused at its permission prompt: make deploy\. Reason: Claude Code would ask a person/);
  });

  it('posts nothing for a call the hook passes', async () => {
    const kit = await working();
    const result = await kit.run(['hook', 'push-guard'], { ...AS_ALPHA, stdin: bash('git status') });
    assert.equal(decisionOf(result), undefined);
    assert.deepEqual(refusalLines(kit, 'bravo'), []);
  });

  it('posts nothing while asks are on, with triage off or with no reviewer', async () => {
    const configs: readonly JsonRecord[] = [
      { ...TRIAGED, prompts: { hookAsks: 'ask' } },
      { ...TRIAGED, prompts: { hookAsks: 'refuse', refusalTriage: 'off' } },
      { ...TEAM, prompts: { hookAsks: 'refuse' } },
    ];
    for (const config of configs) {
      const kit = await working(config);
      assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { ...AS_ALPHA, stdin: FORCE_PUSH })), 'deny');
      assert.deepEqual(refusalLines(kit, 'bravo'), [], JSON.stringify(config));
    }
  });

  it("posts nothing for the reviewer's own refused call", async () => {
    const kit = await working();
    await kit.run(['hook', 'push-guard'], { env: { [ENV.session]: 'bravo' }, stdin: FORCE_PUSH });
    assert.deepEqual(refusalLines(kit, 'bravo'), []);
  });

  it('names a tab with no team session and no task', async () => {
    const kit = new CliHarness(TRIAGED);
    await kit.run(['hook', 'push-guard'], { stdin: FORCE_PUSH });
    assert.match(refusalLines(kit, 'bravo')[0] ?? '', /a tab with no team session \(no task in progress\) had a Bash call/);
  });

  it('reads the input for the event --host-event names, as the hook did', async () => {
    const kit = await working();
    const result = await kit.run(['hook', 'push-guard', '--host-event', 'PreToolUse'], { ...AS_ALPHA, stdin: FORCE_PUSH, host: hostReading(true) });
    assert.equal(decisionOf(result), 'deny');
    assert.match(refusalLines(kit, 'bravo')[0] ?? '', /alpha \(T1\) had a Bash call refused before it ran: git push --force origin main\./);
  });

  it("posts the input gate's refusal of an input the host cannot read, naming no call", async () => {
    const kit = await working();
    const result = await kit.run(['hook', 'push-guard', '--host-event', 'PreToolUse'], { ...AS_ALPHA, stdin: '{}', host: hostReading(false) });
    assert.equal(decisionOf(result), 'deny');
    assert.match(refusalLines(kit, 'bravo')[0] ?? '', /had a tool call refused before it ran\. Reason: teamrig: push-guard refused this call: no call/);
  });

  it('keeps the refusal when the line cannot be posted', async () => {
    const kit = await working();
    const files = new FaultyFiles(kit.files).fail('append', join(TEAM_HOME, 'state', 'inbox', 'bravo.md'), systemError('ENOSPC'));
    const result = await kit.run(['hook', 'push-guard'], { ...AS_ALPHA, stdin: FORCE_PUSH, files });
    assert.equal(result.code, EXIT.ok);
    assert.equal(decisionOf(result), 'deny');
    assert.equal(result.stdout.length, 1);
    assert.deepEqual(result.stderr, []);
    assert.deepEqual(refusalLines(kit, 'bravo'), []);
  });

  it('names what install-guard reached past the 200-char command cut in Reached:, never in the hook reply to the model', async () => {
    const kit = await working();
    const target = `${KIT}/current`;
    const command = `echo ${'x'.repeat(240)} && rm $TEAMRIG_HOME/current`;
    const result = await kit.run(['hook', 'install-guard'], { ...AS_ALPHA, stdin: bash(command), platform: process.platform });
    assert.equal(decisionOf(result), 'deny', target);
    assert.equal(result.stdout.join('\n').includes('"reached"'), false);
    const lines = refusalLines(kit, 'bravo');
    assert.equal(lines.length, 1);
    assert.ok(lines[0]?.includes('Reached: $TEAMRIG_HOME/current. Judge'), lines[0]);
  });

  it('names the refused cd from picker-guard and combines every guard reached item in a guard set', async () => {
    const kit = await working({ ...TRIAGED, pickerGuard: { enabled: true } });
    const preToolBash = (command: string): string =>
      JSON.stringify({ hook_event_name: 'PreToolUse', session_id: CLAUDE_SESSION, cwd: APP, tool_name: 'Bash', tool_input: { command } });
    const dropCdCommand = `echo ${'x'.repeat(240)} && cd .. && npm test`;
    const picked = await kit.run(['hook', 'picker-guard'], { ...AS_ALPHA, stdin: preToolBash(dropCdCommand), platform: process.platform });
    assert.equal(decisionOf(picked), 'deny');
    assert.equal(picked.stdout.join('\n').includes('"reached"'), false);
    const rerunPicked = await kit.run(['hook', 'picker-guard'], { ...AS_ALPHA, stdin: preToolBash('cd sub && git status'), platform: process.platform });
    assert.equal(decisionOf(rerunPicked), 'deny');
    const bothCommand = `echo ${'x'.repeat(240)} && cd .. && rm $TEAMRIG_HOME/current`;
    const combined = await kit.run(['hook', 'guards', 'install-guard', 'picker-guard'], { ...AS_ALPHA, stdin: preToolBash(bothCommand), platform: process.platform });
    assert.equal(decisionOf(combined), 'deny');
    assert.equal(combined.stdout.join('\n').includes('"reached"'), false);
    const lines = refusalLines(kit, 'bravo');
    assert.equal(lines.length, 3);
    assert.ok(lines[0]?.includes('Reached: cd ... Judge'), lines[0]);
    assert.ok(lines[1]?.includes('Reached: cd sub. Judge'), lines[1]);
    assert.ok(lines[2]?.includes('Reached: $TEAMRIG_HOME/current, cd ... Judge'), lines[2]);
  });
});

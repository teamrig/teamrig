import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ConfigLoad } from '../config/load.ts';
import { testConfig } from '../testing/config.ts';
import { hookEventOf } from '../testing/host.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { HookEvent } from '../ports/host/index.ts';
import { fixtureSourceOf, redactableResultOf, redactedLine, rotationText, rotatorOf, withheldLine, withheldResultOf } from './secret-redact.ts';

const join = (...parts: string[]): string => parts.join('');
const TOKEN = join('gh', 'p_', 'a1'.repeat(18));

const bashResult = (stdout: string): { stdout: string; stderr: string; interrupted: boolean; isImage: boolean } => ({ stdout, stderr: '', interrupted: false, isImage: false });

const loaded = (roles: { lead: string; securityReviewer?: string }): ConfigLoad => ({ status: 'loaded', path: 'c.json', config: testConfig({ roles }), issues: [], warnings: [] });

describe('redactableResultOf', () => {
  it('gives the result of a Bash, PowerShell or Grep call, and of a Read of a text file, with its tool', () => {
    for (const tool_name of ['Bash', 'PowerShell', 'Grep']) {
      assert.deepEqual(redactableResultOf(hookEventOf({ tool_name, tool_response: bashResult(TOKEN) })), { tool: tool_name, response: bashResult(TOKEN) });
    }
    const text = { type: 'text', file: { filePath: 'a.txt', content: TOKEN } };
    assert.deepEqual(redactableResultOf(hookEventOf({ tool_name: 'Read', tool_response: text })), { tool: 'Read', response: text });
  });

  it('leaves a tool not probed, a Read of an image, a result that is no object and an event with no call alone', () => {
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'WebFetch', tool_response: { result: TOKEN } })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'Glob', tool_response: { filenames: [TOKEN] } })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'Read', tool_response: { type: 'image', file: { base64: TOKEN } } })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'Bash', tool_response: JSON.stringify(bashResult(TOKEN)) })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_name: 'Bash' })), undefined);
    assert.equal(redactableResultOf(hookEventOf({ tool_response: bashResult(TOKEN) })), undefined);
  });
});

describe('withheldResultOf', () => {
  /** A shell call's end whose host drops a blocked answer whole and takes no replacement, `answer` as it hands it on. */
  const withheldEvent = (answer: unknown): HookEvent => ({
    ...hookEventOf({ tool_name: 'Bash' }),
    call: { kind: 'other', name: 'Bash', input: {}, response: answer, withheldOnBlock: answer },
  });

  it('gives an answer a block withholds, a text one wrapped as its output', () => {
    assert.deepEqual(withheldResultOf(withheldEvent(TOKEN)), { tool: 'Bash', response: { output: TOKEN } });
    assert.deepEqual(withheldResultOf(withheldEvent(bashResult(TOKEN))), { tool: 'Bash', response: bashResult(TOKEN) });
    assert.deepEqual(withheldResultOf(withheldEvent([TOKEN])), { tool: 'Bash', response: { output: [TOKEN] } });
  });

  it("gives an MCP tool's withheld answer, whatever the tool's name (T6171)", () => {
    const answer = { content: [{ type: 'text', text: TOKEN }] };
    const mcp: HookEvent = { ...hookEventOf({ tool_name: 'mcp__docs__search' }), call: { kind: 'other', name: 'mcp__docs__search', input: {}, response: answer, withheldOnBlock: answer } };
    assert.deepEqual(withheldResultOf(mcp), { tool: 'mcp__docs__search', response: answer });
  });

  it('leaves a replaceable answer to redactableResultOf, and an answer a block leaves in place alone', () => {
    const replaceable = hookEventOf({ tool_name: 'Bash', tool_response: bashResult(TOKEN) });
    assert.notEqual(redactableResultOf(replaceable), undefined);
    const both: HookEvent = { ...replaceable, call: { kind: 'other', name: 'Bash', input: {}, replaceable: bashResult(TOKEN), withheldOnBlock: bashResult(TOKEN) } };
    assert.equal(withheldResultOf(both), undefined);
    assert.equal(withheldResultOf(replaceable), undefined);
    assert.equal(withheldResultOf(hookEventOf({ tool_name: 'WebFetch', tool_response: { result: TOKEN } })), undefined);
    assert.equal(withheldResultOf(hookEventOf({ tool_response: bashResult(TOKEN) })), undefined);
  });
});

describe('fixtureSourceOf', () => {
  const SPEC = '/w/r/a.spec.ts';
  const filesWithSpec = (): MemoryFiles => new MemoryFiles({ [SPEC]: TOKEN, '/w/config/prod.yaml': TOKEN });
  const grep = (input: JsonRecord, content: string): { event: HookEvent; found: JsonRecord } => {
    const found = { mode: 'content', filenames: [], content };
    return { event: hookEventOf({ cwd: '/w', tool_name: 'Grep', tool_input: { pattern: 'x', ...input }, tool_response: found }), found };
  };

  it("names a read's own path with its links resolved from the call's folder", async () => {
    const text = { type: 'text', file: { filePath: 'a.spec.ts', content: TOKEN } };
    const read = hookEventOf({ cwd: '/w', tool_name: 'Read', tool_input: { file_path: 'r/a.spec.ts' }, tool_response: text });
    assert.deepEqual(await fixtureSourceOf(read, text, filesWithSpec()), { from: 'file', path: 'r/a.spec.ts', resolved: SPEC });
  });

  it('names a link by where it leads, and leaves a path it cannot resolve unresolved', async () => {
    const files = filesWithSpec();
    files.link('/w/test/prod.yaml', '/w/config/prod.yaml');
    const text = { type: 'text', file: { filePath: 'prod.yaml', content: TOKEN } };
    const link = hookEventOf({ cwd: '/w', tool_name: 'Read', tool_input: { file_path: '/w/test/prod.yaml' }, tool_response: text });
    assert.deepEqual(await fixtureSourceOf(link, text, files), { from: 'file', path: '/w/test/prod.yaml', resolved: '/w/config/prod.yaml' });
    const noFolder = hookEventOf({ tool_name: 'Read', tool_input: { file_path: 'r/a.spec.ts' }, tool_response: text });
    assert.deepEqual(await fixtureSourceOf(noFolder, text, files), { from: 'file', path: 'r/a.spec.ts', resolved: undefined });
  });

  it("names a folder search's texts where its lines open with their file and number", async () => {
    const { event, found } = grep({ path: 'r', output_mode: 'content' }, `r/a.spec.ts:3:${TOKEN}`);
    assert.deepEqual(await fixtureSourceOf(event, found, filesWithSpec()), { from: 'search', texts: ['content', `r/a.spec.ts:3:${TOKEN}`] });
  });

  it('names the searched file for a search of one file, whose lines name no file, whatever its text opens with', async () => {
    const { event, found } = grep({ path: 'r/a.spec.ts', output_mode: 'content', '-n': false }, `tests/a:${TOKEN}`);
    assert.deepEqual(await fixtureSourceOf(event, found, filesWithSpec()), { from: 'file', path: 'r/a.spec.ts', resolved: SPEC });
  });

  it('names none for a folder search whose lines carry no number, nor for a host whose lines are unproven', async () => {
    const { event, found } = grep({ path: 'r', output_mode: 'content', '-n': false }, `tests/a:${TOKEN}`);
    assert.equal(await fixtureSourceOf(event, found, filesWithSpec()), undefined);
    const unproven: HookEvent = {
      ...event,
      call: { kind: 'search', name: 'grep_search', input: {}, path: '/w/r', glob: undefined, showsContent: true, linesNamePaths: false },
    };
    assert.equal(await fixtureSourceOf(unproven, found, filesWithSpec()), undefined);
  });

  it('names none for a shell call, whatever its text says, nor for a read with no path', async () => {
    const ran = bashResult(`r/a.spec.ts:3:${TOKEN}`);
    const files = filesWithSpec();
    assert.equal(await fixtureSourceOf(hookEventOf({ tool_name: 'Bash', tool_input: { command: 'cat r/a.spec.ts' }, tool_response: ran }), ran, files), undefined);
    assert.equal(await fixtureSourceOf(hookEventOf({ tool_name: 'Read', tool_input: {}, tool_response: ran }), ran, files), undefined);
  });
});

describe('rotatorOf', () => {
  it("names the team's security reviewer, else its lead, else the lead in words when no config loaded", () => {
    assert.equal(rotatorOf(loaded({ lead: 'lead', securityReviewer: 'bravo' })), 'bravo');
    assert.equal(rotatorOf(loaded({ lead: 'alpha' })), 'alpha');
    assert.equal(rotatorOf({ status: 'missing', path: 'c.json' }), 'the lead');
    assert.equal(rotatorOf(undefined), 'the lead');
  });
});

describe('rotationText', () => {
  it('names each rotation task once when every kind has one', () => {
    assert.equal(rotationText('bravo', [{ kind: 'GitHub token', task: 'T7' }, { kind: 'AWS key', task: 'T8' }, { kind: 'npm token', task: 'T7' }]), 'bravo rotates it in T7, T8.');
  });

  it('asks the model to file the task when no kind has one, naming each problem once', () => {
    const failed = [{ kind: 'GitHub token', problem: 'the register is locked' }, { kind: 'AWS key', problem: 'the register is locked' }];
    assert.equal(rotationText('bravo', failed), 'ask bravo to rotate it with a register task (filing one failed: the register is locked).');
  });

  it('names the tasks filed and asks for the rest when only some kinds have one', () => {
    assert.equal(
      rotationText('app/security', [{ kind: 'GitHub token', task: 'app/T3' }, { kind: 'AWS key', problem: 'no route' }]),
      'app/security rotates it in app/T3; ask app/security to rotate the rest with a register task (filing one failed: no route).',
    );
  });

  it('names a kind taken for a test fixture, with no task, and how to have it rotated if it is real (T5803)', () => {
    const fixture = { kind: 'literal value assigned to a secret-like name', fixture: true } as const;
    const note = 'the literal value assigned to a secret-like name was masked as a likely test fixture read from a test file, so no task was filed; if it is a real secret, ask bravo for a rotation task.';
    assert.equal(rotationText('bravo', [fixture]), note);
    assert.equal(rotationText('bravo', [{ kind: 'GitHub token', task: 'T7' }, fixture]), `bravo rotates it in T7; ${note}`);
    assert.equal(
      rotationText('bravo', [{ kind: 'GitHub token', problem: 'no route' }, fixture]),
      `ask bravo to rotate the rest with a register task (filing one failed: no route); ${note}`,
    );
  });
});

describe('redactedLine', () => {
  it('names each kind found and what becomes of it, never a value, and says when part of the result went unscanned', () => {
    const whole = redactedLine({ classes: ['GitHub token', 'secret variable value'], cut: false }, 'bravo rotates it in T7.');
    assert.match(whole, /\(GitHub token, secret variable value\)/);
    assert.match(whole, /Treat it as leaked: bravo rotates it in T7\. Do not print it again\.$/);
    assert.match(redactedLine({ classes: ['GitHub token'], cut: true },'bravo rotates it in T7.'), /past the scan's cap and was not checked\.$/);
  });
});

describe('withheldLine', () => {
  it('says the whole result was withheld, names each kind and its rotation, never a value, and how to see the rest', () => {
    assert.equal(
      withheldLine({ classes: ['GitHub token', 'value of a secret variable'] }, 'bravo rotates it in T7.'),
      'teamrig: this result held a secret (GitHub token, value of a secret variable); it was withheld whole before you saw it. Treat it as leaked: bravo rotates it in T7. Do not print it again. To see the rest of the result, run the step again so that its output leaves the secret out.',
    );
  });
});

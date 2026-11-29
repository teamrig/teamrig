import assert from 'node:assert/strict';
import type { HookBridge, HookEvent, JsonRecord, ShellCall } from '../../plugin-api/index.ts';
import { defineContract, type ContractCase, type Subject } from '../contract.ts';

/**
 * What a hook bridge's host does with the sandbox writer's reply (T6012): a shell call before it runs, in the host's
 * own shape, and the host's reading of a reply, the tool input it runs or its refusal.
 */
export interface SandboxWriterWorld {
  /** A hook input of a shell call about to run `command`, which the host gave the call id `id`, in its session `session`. */
  readonly shellStart: (command: string, id: string, session: string) => string;
  /** The tool input the host runs for a tool-start reply, where the reply replaces the model's; undefined where it does not. */
  readonly ranInput: (reply: string) => JsonRecord | undefined;
  /** True when the host refuses the call for a tool-start reply. */
  readonly refused: (reply: string) => boolean;
}

/** The bridge's part the writer needs: the call read from the input, its rewrite and refusal written back. */
export type SandboxWriterPort = Pick<HookBridge, 'parse' | 'reply' | 'inputRewrite'>;
export type SandboxWriterSubject = Subject<SandboxWriterPort, SandboxWriterWorld>;
export type SandboxWriterCase = ContractCase<SandboxWriterPort, SandboxWriterWorld, 'host'>;

/** A model's teamrig line and the host's id of its call, as the writer runs one. */
const LINE = 'teamrig add --title "Ship W1" --priority p1';
const CALL_ID = 'call_writer_1';
/** The host's id of the session the call runs in. */
const SESSION_ID = '019a0000-0000-7000-8000-00000000c0de';
/** The line the writer puts in its place, which only reads the stored run. */
const RESULT_LINE = `teamrig result ${CALL_ID} --session lead`;

function shellCallOf(port: SandboxWriterPort, raw: string): ShellCall {
  const call = port.parse(raw)?.call;
  assert.ok(call?.kind === 'shell', `a shell call's input reads as ${call?.kind ?? 'no call'}`);
  return call;
}

const CASES: readonly SandboxWriterCase[] = [
  {
    id: 'sandbox-writer.declares-rewrite',
    title: 'declares that its host runs a tool call with the input a hook reply gives',
    features: ['hooks.sandbox-writer'],
    run: ({ port }) => {
      assert.equal(port.inputRewrite, true);
    },
  },
  {
    id: 'sandbox-writer.call-id',
    title: "reads a shell call's command and the host's id of the call, which the writer keeps the run's result under",
    features: ['hooks.sandbox-writer'],
    run: ({ port, world }) => {
      const call = shellCallOf(port, world.shellStart(LINE, CALL_ID, SESSION_ID));
      assert.deepEqual([call.command, call.id], [LINE, CALL_ID]);
      assert.equal(call.input['command'], LINE, "the call's input holds the command under `command`, the field the writer replaces");
    },
  },
  {
    id: 'sandbox-writer.session',
    title: "reads the host's id of the session a shell call runs in, which the writer's bootstrap binds as the new team's lead",
    features: ['hooks.sandbox-writer'],
    run: ({ port, world }) => {
      assert.equal(port.parse(world.shellStart(LINE, CALL_ID, SESSION_ID))?.session, SESSION_ID);
    },
  },
  {
    id: 'sandbox-writer.runs-rewrite',
    title: "has the host run a rewrite's input whole, in place of the model's, its other fields kept",
    features: ['hooks.sandbox-writer'],
    run: ({ port, world }) => {
      const call = shellCallOf(port, world.shellStart(LINE, CALL_ID, SESSION_ID));
      const input = { ...call.input, command: RESULT_LINE };
      const reply = port.reply('tool-start', { verdict: { kind: 'rewrite', input, reason: 'ran outside the sandbox' } });
      assert.deepEqual(world.ranInput(reply), input);
      assert.equal(world.refused(reply), false);
    },
  },
  {
    id: 'sandbox-writer.refuses',
    title: "has the host refuse a call the writer refuses, running neither the model's line nor another",
    features: ['hooks.sandbox-writer'],
    run: ({ port, world }) => {
      shellCallOf(port, world.shellStart(`${LINE} && teamrig who`, CALL_ID, SESSION_ID));
      const reply = port.reply('tool-start', { verdict: { kind: 'deny', reason: 'teamrig sandbox writer: one plain command only' } });
      assert.equal(world.refused(reply), true);
      assert.equal(world.ranInput(reply), undefined);
    },
  },
];

/** A shape of the world's own: the call as `{ command, id, session }`, a reply as `{ input }` or `{ deny }`. */
const WORLD: SandboxWriterWorld = {
  shellStart: (command, id, session) => JSON.stringify({ command, id, session }),
  ranInput: (reply) => {
    const parsed: unknown = reply === '' ? undefined : JSON.parse(reply);
    if (typeof parsed !== 'object' || parsed === null || !('input' in parsed)) {
      return undefined;
    }
    const { input } = parsed;
    return typeof input === 'object' && input !== null && !Array.isArray(input) ? Object.fromEntries(Object.entries(input)) : undefined;
  },
  refused: (reply) => reply.includes('"deny"'),
};

/** A bare tool-start event a liar answers with, its call its own. */
function eventWith(call: ShellCall | undefined): HookEvent {
  return {
    name: 'tool-start',
    hostName: undefined,
    session: undefined,
    cwd: undefined,
    transcript: undefined,
    title: undefined,
    helper: undefined,
    call,
    prompt: undefined,
    hostPrompt: false,
    lastReply: undefined,
    stopActive: false,
    source: undefined,
    reason: undefined,
    trigger: undefined,
    model: undefined,
    effort: undefined,
    permission: undefined,
    message: undefined,
    error: undefined,
  };
}

/** A liar that claims the port and does nothing: no rewrite declared, no call read, an empty reply. */
export function nothingSandboxWriter(): SandboxWriterSubject {
  return { world: WORLD, port: { inputRewrite: false, parse: () => eventWith(undefined), reply: () => '' } };
}

/**
 * A liar that says yes to all: every input is one fixed shell call with no id, and every reply has the host run that
 * call's own input, whatever the verdict.
 */
export function yesSandboxWriter(): SandboxWriterSubject {
  const fixed = { command: 'teamrig who' };
  const call: ShellCall = { kind: 'shell', name: 'shell', input: fixed, dialect: 'bash', command: fixed.command, readings: [fixed.command] };
  return { world: WORLD, port: { inputRewrite: true, parse: () => eventWith(call), reply: () => JSON.stringify({ input: fixed }) } };
}

/** What every host's hook bridge must do for the sandbox writer to run a sandboxed model's teamrig line outside it. */
export const SANDBOX_WRITER_CONTRACT = defineContract<SandboxWriterPort, SandboxWriterWorld, 'host'>({
  port: 'sandbox-writer',
  side: 'host',
  cases: CASES,
  liars: [nothingSandboxWriter, yesSandboxWriter],
});

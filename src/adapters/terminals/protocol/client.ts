import {
  INTERFACE_VERSION,
  type JsonRecord,
  type TerminalCapabilities,
  type TerminalFailure,
  type TerminalPort,
  type TerminalRequest,
  type TerminalUnanswered,
  type Unserved,
} from '../../../plugin-api/index.ts';
import {
  capabilitiesOf,
  deliverAnswerOf,
  deliverParams,
  failed,
  idleAnswerOf,
  listAnswerOf,
  openAnswerOf,
  openParams,
  paneAnswerOf,
  replyOf,
  requestLine,
  secretEnvUnreadOf,
  speaksOurMajor,
  splitAnswerOf,
  splitParams,
  type Reply,
  type WireMethod,
} from './wire.ts';

/**
 * What came back of one request line: the program's output, `failed` with why the line never reached it (it would not
 * start), or `unanswered` with why a program that did start gave no output to read (it ran out of time).
 */
export type TransportAnswer = { readonly kind: 'answered'; readonly output: string } | TerminalFailure | TerminalUnanswered;

/**
 * How a request line reaches the outside program and its answer comes back. The pinned program run per request is
 * one; a spec's in-process server is another. It never throws: a failure is an answer. `secret` is the wake token the
 * line holds, if any: a failure's why never repeats it, whatever the program printed.
 */
export type Transport = (line: string, secret?: string) => Promise<TransportAnswer>;

/** What teamrig knows of a program that answered no capabilities: it serves nothing, so nothing is asked of it. */
const NOTHING: TerminalCapabilities = { requests: [], interfaces: [], seesDraft: false };

const UNSERVED: Unserved = { kind: 'unserved' };

/** What a program serves; `secretEnvUnread` is what of its `secretEnv` could not be read, as a line names it. */
export type Known = { readonly kind: 'known'; readonly capabilities: TerminalCapabilities; readonly secretEnvUnread?: string } | TerminalFailure;

/** The id of the first request, its capabilities. */
const FIRST_ID = 1;

/** What a program serves, asked once over `transport`, whatever interfaces it lists; or why it told nothing. */
export async function askCapabilities(transport: Transport): Promise<Known> {
  const answer = await transport(requestLine(FIRST_ID, 'capabilities', { interface: INTERFACE_VERSION }));
  const reply = answer.kind === 'answered' ? replyOf(FIRST_ID, answer.output) : answer;
  if (reply.kind !== 'result') {
    return failed(reply.why);
  }
  const capabilities = capabilitiesOf(reply.result);
  if (capabilities === undefined) {
    return failed("the terminal's first answer lists no capabilities");
  }
  const secretEnvUnread = secretEnvUnreadOf(reply.result);
  return { kind: 'known', capabilities, ...(secretEnvUnread === undefined ? {} : { secretEnvUnread }) };
}

/**
 * A terminal reached through the terminal protocol: the port an outside program serves, so the same contract holds
 * it and a built-in terminal. Its first request asks what the program serves, once; a request it did not list answers
 * unserved without running the program, and one it cannot answer, because the program speaks no interface of teamrig's
 * major or answered no capabilities, answers failed with why. Only an open tells a request that got no answer from one
 * that failed, since sending it twice may open two panes. Every answer is checked as outside data (`wire.ts`).
 */
export function protocolTerminal(transport: Transport): TerminalPort {
  let next = FIRST_ID;
  const call = async (method: WireMethod, params: JsonRecord, secret?: string): Promise<Reply> => {
    next += 1;
    const id = next;
    const answer = await transport(requestLine(id, method, params), secret);
    return answer.kind === 'answered' ? replyOf(id, answer.output, secret) : answer;
  };

  let known: Promise<Known> | undefined;
  const learn = async (): Promise<Known> => {
    const state = await askCapabilities(transport);
    if (state.kind !== 'known' || speaksOurMajor(state.capabilities)) {
      return state;
    }
    return failed(`the terminal speaks no interface version of ${INTERFACE_VERSION}'s major`);
  };
  const knowing = (): Promise<Known> => {
    known ??= learn();
    return known;
  };

  /**
   * Runs `method` if the program serves it and reads its result with `read`; else unserved, failed or unanswered with
   * why. `secret` is the wake token in `params`, which no why repeats.
   */
  const asked = async <Answer>(method: TerminalRequest, params: JsonRecord, read: (result: JsonRecord, secret?: string) => Answer, secret?: string): Promise<Answer | Unserved | TerminalFailure | TerminalUnanswered> => {
    const state = await knowing();
    if (state.kind !== 'known') {
      return state;
    }
    if (!state.capabilities.requests.includes(method)) {
      return UNSERVED;
    }
    const reply = await call(method, params, secret);
    return reply.kind === 'result' ? read(reply.result, secret) : reply;
  };

  /** `asked` for a request that may be sent again: one that got no answer reads as failed. */
  const served = async <Answer extends { readonly kind: string }>(method: TerminalRequest, params: JsonRecord, read: (result: JsonRecord, secret?: string) => Answer, secret?: string): Promise<Answer | Unserved | TerminalFailure> => {
    const answer = await asked<{ readonly kind: 'read'; readonly answer: Answer }>(method, params, (result) => ({ kind: 'read', answer: read(result, secret) }), secret);
    switch (answer.kind) {
      case 'read':
        return answer.answer;
      case 'unanswered':
        return failed(answer.why);
      default:
        return answer;
    }
  };

  return {
    capabilities: async () => {
      const state = await knowing();
      return state.kind === 'known' ? state.capabilities : NOTHING;
    },
    open: (request) => asked('open', openParams(request), openAnswerOf, request.wakeToken),
    split: (request) => served('split', splitParams(request), splitAnswerOf, request.wakeToken),
    focus: (pane) => served('focus', { pane }, (result) => paneAnswerOf('focus', result)),
    close: (pane) => served('close', { pane }, (result) => paneAnswerOf('close', result)),
    restart: (pane, resume) => served('restart', { pane, resume }, (result) => paneAnswerOf('restart', result)),
    rename: (pane, title) => served('rename', { pane, title }, (result) => paneAnswerOf('rename', result)),
    deliver: (pane, wake) => served('deliver', deliverParams(pane, wake), deliverAnswerOf, wake.token),
    isIdle: (pane) => served('isIdle', { pane }, idleAnswerOf),
    list: () => served('list', {}, listAnswerOf),
  };
}

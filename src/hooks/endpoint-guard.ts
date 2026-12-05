import { DEFAULT_ENDPOINT_GUARD } from '../config/defaults.ts';
import type { ConfigLoad } from '../config/load.ts';
import type { EndpointGuardConfig } from '../config/types.ts';
import { clipEnd } from '../core/clip.ts';
import { isRecord } from '../core/guards.ts';
import { printable } from '../core/printable.ts';
import { guardedEndpointOf, type GuardedEndpoint } from '../endpoint-guard/endpoints.ts';
import { endpointMatchIn, type EndpointMatch } from '../endpoint-guard/match.ts';
import { runsOf } from '../package-guard/programs.ts';
import type { HookEvent, HookReply, ShellCall } from '../ports/host/index.ts';
import { scriptsRunBy } from '../scripts/entries.ts';
import type { ScriptTexts } from '../scripts/texts.ts';
import { refusal } from './permission.ts';

export interface EndpointGuardEnv extends EndpointGuardConfig {
  /** The folder to judge from when the event names none. */
  readonly cwd: string;
  readonly home: string;
  /** Reads the script files a shell line starts, for the endpoints they name. */
  readonly scripts: ScriptTexts;
}

/** Where a call reaches a listed endpoint: the match, and the script it is in when the line runs one. */
export interface EndpointReach {
  readonly match: EndpointMatch;
  readonly script: string | undefined;
}

/** The excerpt the refusal quotes: enough to find the spot again, never a whole script line. */
const EXCERPT_MAX = 80;

/** What the guard refuses. A missing or unreadable config keeps the default (no endpoint), as every guard's own config does. */
export function endpointGuardOf(load: ConfigLoad | undefined): EndpointGuardConfig {
  return load?.status === 'loaded' ? load.config.endpointGuard : DEFAULT_ENDPOINT_GUARD;
}

/** Why the call is refused: the endpoint, where the call names it, and what the agent does instead. */
export function endpointReason(reach: EndpointReach, teamReason: string): string {
  const { match, script } = reach;
  const where = script === undefined ? '' : ` in the script ${printable(script)} the line runs`;
  const own = teamReason === '' ? '' : ` ${teamReason}`;
  return (
    `teamrig endpoint guard: this call reaches ${match.endpoint}, an endpoint the team keeps from agents ` +
    `[endpointGuard.endpoints]: a ${match.form}${where}, \`${printable(clipEnd(match.excerpt, EXCERPT_MAX))}\`.${own} ` +
    'Do not reach it another way: name the endpoint and what you need in words, and ask the owner to run the call in ' +
    'their own terminal.'
  );
}

/**
 * The reply to a tool call about to run: a refusal when it reaches an endpoint the team lists (a port, a host and port
 * or a Kubernetes resource name), else none, so the other guards and the normal permission flow decide. A shell line
 * is read in each text its shell may run and in each script file it starts; a page fetch by its address; a call of a
 * kind the core has no rule for (an MCP tool, a host's own tool) in every field of its input. A file read, an edit or
 * a search only names the endpoint, so it passes. Such an endpoint adds a credential to each request it forwards, so
 * the guard never asks: an agent never reaches it, the owner does by hand (T813).
 */
export function endpointGuardReply(event: HookEvent, env: EndpointGuardEnv): HookReply | undefined {
  const endpoints = env.endpoints.map(guardedEndpointOf).filter((endpoint) => endpoint !== undefined);
  const { call } = event;
  if (endpoints.length === 0 || call === undefined) {
    return undefined;
  }
  const reach =
    call.kind === 'shell'
      ? shellReach(call, event.cwd ?? env.cwd, endpoints, env)
      : call.kind === 'web'
        ? textReach(call.url === undefined ? [] : [call.url], endpoints)
        : call.kind === 'other'
          ? textReach(inputLeaves(call.input), endpoints)
          : undefined;
  return reach === undefined ? undefined : refusal(endpointReason(reach, env.reason));
}

/** The first listed endpoint one of `texts` reaches. */
function textReach(texts: Iterable<string>, endpoints: readonly GuardedEndpoint[]): EndpointReach | undefined {
  for (const text of texts) {
    const match = endpointMatchIn(text, endpoints);
    if (match !== undefined) {
      return { match, script: undefined };
    }
  }
  return undefined;
}

/**
 * Each string or number in the input as `key: value`, so a bare `port: 7300` counts; an array's items under their
 * array's key. Every level is read, since a field skipped for its depth would be a way past the guard: the walk keeps
 * its own stack, so no nesting overflows the call stack, and parsed JSON holds no cycle.
 */
function* inputLeaves(input: unknown): Generator<string> {
  const stack: { readonly value: unknown; readonly key: string }[] = [{ value: input, key: '' }];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const { value, key } = next;
    if (typeof value === 'string' || typeof value === 'number') {
      yield key === '' ? String(value) : `${key}: ${value}`;
    } else if (Array.isArray(value)) {
      // Pushed last to first, so the first item is read first; one push each, as a spread of a long array overflows.
      for (const item of [...value].reverse()) {
        stack.push({ value: item, key });
      }
    } else if (isRecord(value)) {
      for (const [name, item] of Object.entries(value).reverse()) {
        stack.push({ value: item, key: name });
      }
    }
  }
}

/** For a shell line: the first endpoint a text its shell may run reaches, else the first one a script it starts names. */
function shellReach(call: ShellCall, cwd: string, endpoints: readonly GuardedEndpoint[], env: EndpointGuardEnv): EndpointReach | undefined {
  const inLine = textReach(call.readings, endpoints);
  if (inLine !== undefined) {
    return inLine;
  }
  for (const text of call.readings) {
    const runs = runsOf(text, { cwd, home: env.home, dialect: call.dialect });
    for (const script of scriptsRunBy(runs, env.scripts, env.home)) {
      const match = endpointMatchIn(script.text, endpoints);
      if (match !== undefined) {
        return { match, script: script.path };
      }
    }
  }
  return undefined;
}

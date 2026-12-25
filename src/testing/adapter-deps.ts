import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import {
  chatDepsOf, socialDepsOf, socialReachOf, type ChatDeps, type ConnectorAdapter, type ConnectorDeclaration, type ConnectorDeps, type ConnectorPorts,
  type HostDeps, type JsonRecord, type ProgramRunner, type SocialDeps, type TerminalDeps,
} from '../plugin-api/index.ts';
import { FakeCredentials } from './fake-credentials.ts';
import { FakeHttp } from './fake-http.ts';
import { FakeProcesses } from './fake-processes.ts';

const noProgram: ProgramRunner = () => Promise.reject(new Error('no program runs here'));

/** What a loader hands a host adapter, on Linux with an empty environment and no program to run; `over` replaces fields. */
export function hostDeps(over: Partial<HostDeps> = {}): HostDeps {
  return { env: {}, platform: 'linux', run: noProgram, ...over };
}

/** What a loader hands a terminal adapter, on Linux with an empty environment and processes that start nothing; `over` replaces fields. */
export function terminalDeps(over: Partial<TerminalDeps> = {}): TerminalDeps {
  return { env: {}, platform: 'linux', processes: new FakeProcesses(), cwd: '/work', ...over };
}

/**
 * The scanner a loader hands a connector, also finding the team's `extra` patterns. An adapter's spec builds its
 * scanner here: the plugin API hands an adapter the scanner's type alone, never the class.
 */
export function secretScanner(extra: readonly string[] = []): SecretScanner {
  return new SecretScanner(extra);
}

/** What a loader hands a connector adapter, with no credential stored, no program to run and no API that answers; `over` replaces fields. */
export function connectorDeps(over: Partial<ConnectorDeps> = {}): ConnectorDeps {
  return { run: noProgram, http: new FakeHttp(), credentials: new FakeCredentials(), env: {}, scanner: secretScanner(), stamp: true, ...over };
}

/** What a chat connector is handed (C2 of #2473's review), as the loader's deps narrow to; `over` replaces fields. */
export function chatDeps(declaration: ConnectorDeclaration, over: Partial<ConnectorDeps> = {}): ChatDeps {
  return chatDepsOf(connectorDeps(over), declaration);
}

/**
 * What a social connector is handed (#3933) with `section` as its config section; `over` replaces fields. The spec
 * fails when the declaration asks the section for a host and it names none.
 */
export function socialDeps(declaration: ConnectorDeclaration, section: JsonRecord = {}, over: Partial<ConnectorDeps> = {}): SocialDeps {
  const read = socialReachOf(declaration.id, declaration.socialHosts ?? [], section);
  assert.ok(read.kind === 'bound', JSON.stringify(read));
  return socialDepsOf(connectorDeps(over), read.reach);
}

/** The ports `adapter` builds from `deps` with `section` as its config section; the spec fails when the section has a problem. */
export function portsOf<Ports extends ConnectorPorts>(adapter: ConnectorAdapter<Ports>, deps: ConnectorDeps = connectorDeps(), section: JsonRecord = {}): Ports {
  const problems: string[] = [];
  const build = adapter.configure(section, (key, problem) => problems.push(`${key} ${problem}`));
  assert.deepEqual(problems, []);
  return build(deps);
}

import type { CodeHost, HostPulls } from '../issues/host.ts';
import { heldOrFailed, withReads, type GivenText } from './held-port.ts';

/** A connector's code host as the core is given it, checked as its tracker is (`heldTracker`). */

/** The reads of a code host that give text someone outside wrote. A read added to the port that gives one belongs here. */
type TextReads = { readonly [Name in 'pulls']: CodeHost[Name] };

function heldPulls(codeHost: CodeHost, listed: HostPulls): HostPulls {
  const pulls = listed.kind === 'listed' ? [...listed.open, ...listed.changed] : [];
  return heldOrFailed(codeHost.name, listed, pulls.flatMap(({ title, head }): GivenText[] => [["a pull request's title", title], ["a pull request's branch name", head]]));
}

function checkedReads(codeHost: CodeHost): TextReads {
  return {
    pulls: async (repo, since) => heldPulls(codeHost, await codeHost.pulls(repo, since)),
  };
}

/** `codeHost` with its text reads checked and all else as the connector built it (`withReads`). */
export function heldCodeHost(codeHost: CodeHost): CodeHost {
  return withReads(codeHost, checkedReads(codeHost));
}

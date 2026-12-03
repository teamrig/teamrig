---
name: dev-every-ai-cli
description: Weigh every teamrig fix or feature on each AI CLI, saying per host needed, covered or n/a, then build it once behind the host port and test each host.
---

# Every AI CLI

teamrig runs on several AI CLIs (one adapter each under `src/adapters/hosts`, and the next one added there), and a fix made for the one you work in is often needed, or broken, on the others. So every bug
fix and every feature, in any teamrig repository, by a maintainer or an outside contributor, weighs each host before it
is built ([How it behaves for everyone](../../../CONTRIBUTING.md#how-it-behaves-for-everyone)).

1. **Per host, one verdict with its reason**, written on the task and in the change request's `## Reach`, one line per
   host the adapters table (`src/composition/adapters.ts`) names:
   - `needed`: the host shows the bug or lacks the feature, and this change fixes it there;
   - `covered`: the host already behaves right, and the reason says why (its own setting, an earlier change);
   - `n/a`: the change cannot reach that host, and the reason says why (a host that has no such surface).

   A guess is not a verdict: read the host's adapter and its manifest rows (`declaration.ts`, `docs/parity.md`) or
   run it, and say which.
2. **Build it once, behind the host port.** The core asks a port (`src/ports/host`) and each adapter answers it; no
   host's name, path or file in core code (`tools/ci/host-words.json` counts them and refuses a rise). A host that
   cannot do it answers `unsupported('<why>')`, so the user sees a notice, never a silent skip. A need the port lacks
   is a port change first, in its own commit (`dev-add-adapter`).
3. **Test each host.** A port behaviour gets its case in the shared conformance suite (`src/conformance/host`), which
   a host adapter's `contracts.test.ts` runs (an adapter without one yet gets it with the first case it serves); a host that cannot hold a case lists it in `without` with the
   reason, and its manifest row says the same. A fix in one adapter gets a spec beside it, over the fakes in `src/testing/`.
4. **A host that cannot do it yet gets its own task**, linked to the fix (`teamrig add ... --after <fix>`, or a linked
   issue for an outside contributor), and its row stays `partial` or `unsupported` with that notice until it lands.
5. **A bug closes only once it is fixed on every host it was `needed` on**: a regression test that failed on the old
   code covers it, and its original repro, rerun on the installed fix on each of those hosts, no longer shows.

## Traps

- The host you work in is the one you test by habit: the verdict for the others is the point of this skill, so write
  it before you build, not after.
- `covered` because a host "probably" does it is a false claim users plan on; name the file or the run that shows it.
- A change in `plugins/teamrig/hooks` reaches every host that loads teamrig's hooks, each through its own adapter's
  hook file: check each host's hook wiring, not only the one in this session.
- Some AI CLIs read only the shared agents file at the repo root, not this repo's rules file, and only one loads
  these skills by name: a rule for contributors goes in the rules file, and `npm run docs:agents` draws the agents
  file from it, each skill linked to its file. No other agents file, override or host rules file goes anywhere in
  the tree: a CLI would load it from the folder it runs in, and `tools/docs/agents-file.test.ts` names any it finds.

Last verified: 2026-12-03

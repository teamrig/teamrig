import type { CliRuntime } from '../cli/runtime.ts';
import { NO_CHATS } from '../composition/chat-ports.ts';
import { referenceTerminal } from '../conformance/index.ts';
import { unprovedOwnerProof } from '../owner-proof/port.ts';
import { FakeCredentials, TEST_OWNERS } from './fake-credentials.ts';
import { FakeGh } from './fake-gh.ts';
import { FakeHttp } from './fake-http.ts';
import { FakeReleaseAttestations } from './fake-release-attestations.ts';
import { FakePackageRegistry } from './fake-package-registry.ts';
import { FakeTerminal } from './fake-terminal.ts';
import { FakeTerminalHosts } from './fake-terminal-hosts.ts';
import { FakeSignIn } from './fake-sign-in.ts';
import { FakeWebhook } from './fake-webhook.ts';
import { programOverGh } from './program-over-gh.ts';
import { terminalProgram } from './terminal-protocol-host.ts';

/**
 * The outside tools a run reaches: a connector's program and HTTP API, pinned terminal hosts, saved keys, the package
 * registry, the webhook, the pinned terminal program the kit checks.
 */
export type ServicesWorld = Pick<CliRuntime, 'run' | 'terminalPrograms' | 'terminalHosts' | 'credentials' | 'keys' | 'http' | 'releaseVerifier' | 'releaseAttestations' | 'packageRegistry' | 'webhook' | 'chats' | 'signIn' | 'ownerProof'>;

/**
 * Outside tools when a run does not care about them: the one program a connector's tool runner runs is gh, which sees
 * no repository, a key is saved for each of TEST_OWNERS, no pinned terminal host answers, no person types at the
 * terminal, no outside API answers, no release has an attestation filed nor a bundle that verifies, the package
 * registry holds no package, a pinned terminal program is the reference terminal over the protocol, staged nowhere,
 * and no owner proof adapter is proved, as on a machine today.
 */
export function quietServices(): ServicesWorld {
  const credentials = new FakeCredentials().savesTokensFor(TEST_OWNERS);
  return {
    run: programOverGh(new FakeGh()),
    terminalPrograms: { stage: async (_bytes, sha256, name) => `/staged/${sha256}/${name}`, run: terminalProgram(referenceTerminal).run },
    terminalHosts: new FakeTerminalHosts(),
    credentials,
    keys: { keeper: credentials, terminal: new FakeTerminal() },
    http: new FakeHttp(),
    releaseVerifier: async () => ({ kind: 'failed', why: 'no release bundle verifies in a quiet world' }),
    releaseAttestations: new FakeReleaseAttestations(),
    packageRegistry: new FakePackageRegistry(),
    webhook: new FakeWebhook(),
    chats: NO_CHATS,
    signIn: new FakeSignIn(),
    ownerProof: unprovedOwnerProof,
  };
}

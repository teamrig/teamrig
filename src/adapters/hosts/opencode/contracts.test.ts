import { bind, PERMISSIONS_CONTRACT, SANDBOX_WRITER_CONTRACT, type SandboxWriterWorld } from '../../../conformance/index.ts';
import { describeContracts } from '../../../testing/contracts.ts';
import { declaration } from './declaration.ts';
import { hookBridge } from './hook-bridge.ts';
import { hostPaths } from './paths.ts';
import { opencodePermissions } from './permissions.ts';
import { opencodePermissionsWorld } from '../../../testing/opencode-permissions-world.ts';
import { toolCallShape } from './tool-call.ts';

/**
 * The sandbox writer needs a rewritten tool input, which OpenCode's bridge does not claim until slice 3 proves it. Every
 * case is left out with that reason, as `hooks.sandbox-writer` stays partial.
 */
const world: SandboxWriterWorld = {
  shellStart: () => '{}',
  ranInput: () => undefined,
  refused: () => true,
};

const NOT_YET = 'the OpenCode bridge does not claim a rewritten tool input until slice 3 proves the host runs one';

const NO_BYPASS = "OpenCode 2.5.1 has no config setting that turns every prompt off; --auto is a CLI flag teamrig's launcher never passes";

const BOUND = [
  bind({
    contract: SANDBOX_WRITER_CONTRACT,
    make: () => ({ port: hookBridge(toolCallShape('linux')), world }),
    without: {
      'sandbox-writer.declares-rewrite': NOT_YET,
      'sandbox-writer.call-id': NOT_YET,
      'sandbox-writer.session': NOT_YET,
      'sandbox-writer.runs-rewrite': NOT_YET,
      'sandbox-writer.refuses': NOT_YET,
    },
  }),
  bind({
    contract: PERMISSIONS_CONTRACT,
    make: () => ({ port: opencodePermissions({ env: {}, platform: 'linux' }, hostPaths({}, 'linux')), world: opencodePermissionsWorld }),
    without: { 'permissions.names-bypass': NO_BYPASS },
  }),
];

describeContracts({ side: 'host', declaration, bound: BOUND });

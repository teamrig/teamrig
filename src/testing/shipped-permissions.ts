import { isUnsupported, type HostAllowGrammar, type HostPermissions } from '../ports/host/index.ts';
import { quietWorld } from './quiet-world.ts';

/**
 * The shipped host's permission rules, as a quiet world's run carries them: a spec of code that reads or writes
 * permission rules asks here, never an adapter's own file. A host that keeps none fails the spec with its reason.
 */
export function shippedPermissions(): HostPermissions {
  const { permissions } = quietWorld().host({ env: {}, platform: 'linux' });
  if (isUnsupported(permissions)) {
    throw new Error(`the shipped host keeps no permission rule: ${permissions.notice}`);
  }
  return permissions;
}

/** The shipped host's allow-rule grammar, which a trim reads; a host with none fails the spec. */
export function shippedAllowGrammar(): HostAllowGrammar {
  const grammar = shippedPermissions().allowGrammar;
  if (grammar === undefined) {
    throw new Error('the shipped host has no allow-rule grammar');
  }
  return grammar;
}

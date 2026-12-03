import { isUnsupported, type HostPorts } from '../ports/host/index.ts';

/**
 * What keeps a host from being installed at all: teamrig reaches a host through its plugin store (the plugin port) or
 * through the person's own hooks file (the userHooks port), so a host that builds neither leaves its users no install
 * route (T5557 design item 3). One line naming both reasons, or none.
 */
export function installRouteProblems(ports: Pick<HostPorts, 'plugin' | 'userHooks'>): readonly string[] {
  const { plugin, userHooks } = ports;
  if (!isUnsupported(plugin) || !isUnsupported(userHooks)) return [];
  return [`it builds no install route: neither its plugin port (${plugin.notice}) nor its userHooks port (${userHooks.notice}), so no user of this host can install teamrig`];
}

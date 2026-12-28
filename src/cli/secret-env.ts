import type { KitConfig } from '../config/types.ts';
import { secretEnvInForce, type ReliedVariables } from '../core/secret-env.ts';
import { terminalInsideVariables } from '../open/open-tab.ts';
import { reliedVariablesOf } from './host.ts';
import type { CliRuntime } from './runtime.ts';

/** The variables no terminal host may have left out, as the adapters declare them: the AI CLI hosts' and the terminals'. */
export async function neededVariablesOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>): Promise<ReliedVariables> {
  return { names: reliedVariablesOf(runtime), terminals: await terminalInsideVariables() };
}

/**
 * The variables the team's terminal hosts keep a secret in, which teamrig leaves out of the team's commands it starts,
 * as it does the credentials (core/child-env.ts): the lists the owner pinned, of every pinned host, as a session may
 * run in any of them. The pin a host had before does not count. A team that pinned no list loads no declaration.
 */
export async function hiddenVariablesOf(runtime: CliRuntime, config: Pick<KitConfig, 'terminalHosts'>): Promise<readonly string[]> {
  const lists = Object.values(config.terminalHosts).map((pin) => pin.secretEnv ?? []);
  return lists.every((list) => list.length === 0) ? [] : secretEnvInForce(lists, await neededVariablesOf(runtime));
}

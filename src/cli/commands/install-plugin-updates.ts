import type { ShippedHost } from '../../composition/host-ports.ts';
import { KIT_NAME } from '../../core/home.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { hostPresence, pluginAutoUpdate, type HostOutcome } from './setup-hosts.ts';

/**
 * `teamrig install`'s plugin updates step: each chosen AI CLI on this machine that can update a plugin's marketplace by
 * itself is set to do so for teamrig's, as `setup hosts` sets it. It runs after the inputs step, where a person may
 * turn kit auto-update off, which holds for this too. A host that updates no marketplace by itself says n/a: its kit
 * is what kit auto-update moves. Without `write` it writes nothing.
 */
export async function pluginUpdatesStep(runtime: CliRuntime, hosts: readonly ShippedHost[], write: boolean): Promise<ExitCode> {
  runtime.out.stdout('STEP plugin updates');
  const outcomes: HostOutcome[] = [];
  for (const shipped of hosts) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    if ((await hostPresence(runtime, ports)).kind !== 'absent') {
      outcomes.push((await pluginAutoUpdate(runtime, shipped.name, ports, write)) ?? notItsOwn(shipped.name));
    }
  }
  if (outcomes.length === 0) {
    outcomes.push({ lines: ['SKIPPED the plugin updates: no AI CLI was found on this machine'], failed: false });
  }
  outcomes.forEach((outcome) => outcome.lines.forEach((line) => runtime.out.stdout(`  ${line}`)));
  return outcomes.some((outcome) => outcome.failed) ? EXIT.failed : EXIT.ok;
}

function notItsOwn(name: string): HostOutcome {
  return { lines: [`n/a ${name}: it has no ${KIT_NAME} marketplace it could update by itself`], failed: false };
}

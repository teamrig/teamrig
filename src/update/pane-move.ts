/**
 * What docks the task pane in a host that installs plugins, and moves a machine off the pane's old plugin name: a pure
 * plan over the host's own plugin and marketplace lists, so a preview, an install and a later offer say and run the same.
 */
import { PANE_MARKETPLACE } from '../kit/kit-marketplace.ts';
import type { HostPlugin, PluginInstall } from '../ports/host/index.ts';
import { OLD_PANE_PLUGIN, PANE_PLUGIN } from './sources.ts';

/** The parts of a host's plugin port the plan asks. */
export type PanePluginPort = Pick<HostPlugin, 'installs' | 'installSteps' | 'uninstallSteps' | 'marketplaceFrom'>;

export interface PaneMove {
  /** The arguments to the host's program, one run each in order: the new name docked first, then the old one removed. */
  readonly steps: readonly (readonly string[])[];
  /** The marketplace the pane is docked from; undefined when it is docked already. */
  readonly docksFrom: string | undefined;
  /** The installs under the old name the steps uninstall, one per host key. */
  readonly removes: readonly PluginInstall[];
  /** The installs under the old name left to the person, such as one a project's own settings hold. */
  readonly leaves: readonly PluginInstall[];
  /** The install that counts as docked now. */
  readonly current: PluginInstall | undefined;
}

/**
 * The plan for the lists as they read now. The new name is installed before the old one goes, so a step that fails
 * leaves a pane in place. While an old install that serves every project is to go, only a new one that also serves
 * every project counts as docked: one project's own would leave every other project without a pane.
 */
export function paneMove(plugin: PanePluginPort, pluginListText: string, marketplacesText: string): PaneMove {
  const installs = plugin.installs(pluginListText) ?? [];
  const olds = installs.filter((each) => each.plugin === OLD_PANE_PLUGIN);
  const removes = plugin.uninstallSteps === undefined ? [] : uniqueByKey(olds.filter(servesEveryProject));
  const removedKeys = new Set(removes.map((each) => each.key));
  const leaves = olds.filter((each) => !(servesEveryProject(each) && removedKeys.has(each.key)));
  const current = installs.find((each) => each.plugin === PANE_PLUGIN && (removes.length === 0 || servesEveryProject(each)));
  const marketplace = listedMarketplace(plugin, marketplacesText);
  const docks = current === undefined ? (plugin.installSteps?.(marketplacesText, PANE_PLUGIN, marketplace, PANE_MARKETPLACE.repository) ?? []) : [];
  return {
    steps: [...docks, ...removes.flatMap((each) => plugin.uninstallSteps?.(OLD_PANE_PLUGIN, each.marketplace) ?? [])],
    docksFrom: current === undefined ? marketplace : undefined,
    removes,
    leaves,
    current,
  };
}

/** The name this machine lists the pane's marketplace by, whichever of its repositories it was added from. */
function listedMarketplace(plugin: PanePluginPort, marketplacesText: string): string {
  return plugin.marketplaceFrom?.(marketplacesText, [PANE_MARKETPLACE.repository, PANE_MARKETPLACE.earlierRepository]) ?? PANE_MARKETPLACE.name;
}

function servesEveryProject(install: PluginInstall): boolean {
  return install.reach.kind === 'every project';
}

/** One install per host key: the host uninstalls a plugin by its key, once. */
function uniqueByKey(installs: readonly PluginInstall[]): readonly PluginInstall[] {
  return installs.filter((each, at) => installs.findIndex((other) => other.key === each.key) === at);
}

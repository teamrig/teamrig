/**
 * The marketplace teamrig's plugin installs from on a host that loads plugins: its name, as its catalog
 * (`.claude-plugin/marketplace.json` at the repository's root) gives it, and the GitHub repository that holds the
 * catalog, as a host's program adds it.
 */
export const KIT_MARKETPLACE = { name: 'teamrig', repository: 'teamrig/teamrig' } as const;

/**
 * The marketplace the docked task pane installs from on a host that loads plugins: the name the teamrig/ui
 * repository's catalog gives it, that repository, and the name the repository had before, which a machine that added
 * the marketplace then still lists it by.
 */
export const PANE_MARKETPLACE = { name: 'teamrig-pane', repository: 'teamrig/ui', earlierRepository: 'teamrig/teamrig-pane' } as const;

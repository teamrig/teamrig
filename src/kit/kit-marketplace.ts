/**
 * The marketplace teamrig's plugin installs from on a host that loads plugins: its name, as its catalog
 * (`.claude-plugin/marketplace.json` at the repository's root) gives it, and the GitHub repository that holds the
 * catalog, as a host's program adds it.
 */
export const KIT_MARKETPLACE = { name: 'teamrig', repository: 'teamrig/teamrig' } as const;

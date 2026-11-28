/**
 * The released UI this teamrig starts (T4761): a constant of the source, so it ships inside the teamrig release that
 * was reviewed with it. It is never read from the team config, which a session can edit: a pin there would let one
 * point the fetch at an archive of its own. The pull request that pins a teamrig-pane release sets it, with a local
 * rebuild at that tag giving the same sha256 (`npm run ui:archive` in teamrig-pane at the tag).
 */
import type { UiPin } from './released.ts';

export const RELEASED_UI: UiPin | undefined = {
  version: '0.87.0',
  url: 'https://github.com/teamrig/teamrig-pane/releases/download/teamrig-pane-v0.87.0/teamrig-ui.json',
  sha256: 'c3641929d6d1703a23c2cfb2c6b70421874f0075d54b5bd5b1ef1e79b26e5b5d',
};

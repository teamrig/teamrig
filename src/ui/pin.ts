/**
 * The released UI this teamrig starts (T4761): a constant of the source, so it ships inside the teamrig release that
 * was reviewed with it. It is never read from the team config, which a session can edit: a pin there would let one
 * point the fetch at an archive of its own. The pull request that pins a teamrig-ui release sets it, with a local
 * rebuild at that tag giving the same sha256 (`npm run ui:archive` in teamrig/ui at the tag).
 */
import type { UiPin } from './released.ts';

export const RELEASED_UI: UiPin | undefined = {
  version: '0.92.1',
  url: 'https://github.com/teamrig/ui/releases/download/teamrig-ui-v0.92.1/teamrig-ui.json',
  sha256: '2eab8afd788d121e8b9732f0694fbcba94bbdac3792c9709b1dde2588c90cc39',
};

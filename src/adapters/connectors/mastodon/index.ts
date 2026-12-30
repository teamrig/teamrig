import { defineSocialConnector } from '../../../plugin-api/index.ts';
import { parseMastodonConfig } from './config.ts';
import { declaration } from './declaration.ts';
import { MastodonSocial } from './social.ts';

/** The Mastodon connector: the team's public posts on the one server its config names, with the key saved for it. */
export default defineSocialConnector({
  declaration,
  parseConfig: parseMastodonConfig,
  create: (deps, config) => new MastodonSocial(deps, config, Date.now),
});

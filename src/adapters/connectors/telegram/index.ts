import { defineChatConnector } from '../../../plugin-api/index.ts';
import { parseConfig } from './config.ts';
import { declaration } from './declaration.ts';
import { TelegramChat } from './port.ts';

/** The Telegram connector: the team's notices, sent to the user's private chat with a bot of their own. */
export default defineChatConnector({ declaration, parseConfig, create: (deps, config) => new TelegramChat(deps, config) });

import type { ConnectorGroup } from '../feature.ts';

/** What a chat connector, the app the user reads the team's notices on, is asked for (#2473). */
export const CHAT_FEATURES = {
  'chat.send': { kind: 'chat', doc: "a notice sent to the user's chat app, its text and marks as core gave them", byDefault: 'on' },
  'chat.split': { kind: 'chat', doc: "a long notice split at a section, list item, line or space, its marks kept on their text", byDefault: 'on' },
  'chat.start': { kind: 'chat', doc: 'the app made ready, a second reader on the same credential told as a conflict', byDefault: 'on' },
  'chat.poll': { kind: 'chat', doc: "the user's replies read in order, each a request to the team, never an approval", byDefault: 'on' },
} as const satisfies ConnectorGroup<'chat'>;

import { chatCredentialDigest, isRecord, numberField, type ChatBody, type ChatDeps, type ChatPage, type ChatPort, type ChatSend, type ChatStart } from '../../../plugin-api/index.ts';
import { BotClient, isTokenShaped, type ApiAnswer } from './client.ts';
import type { TelegramConfig } from './config.ts';
import { entitiesOf, type Entity } from './entities.ts';
import { splitBody, type SplitLimits } from './split.ts';

/**
 * `length`: Bot API, sendMessage: a text is 1 to 4096 characters. The page does not name the unit there; UTF-16 units
 * are never fewer than characters, so a part counted in them is never too long. `marks`: the page names no most, and
 * 100 is what a sender in use keeps to (#2473).
 */
const LIMITS: SplitLimits = { length: 4096, marks: 100 };

/** The wait after a 429 that names none (Bot API, ResponseParameters: `retry_after` is optional). */
const DEFAULT_WAIT_SECONDS = 5;

/** The statuses that say the token is no bot's: 401, and 404 for one whose form is wrong. The page documents neither. */
const TOKEN_REFUSED: readonly number[] = [401, 404];

/** How the app words a refusal of the formatting. The page documents no error text, so a new wording ends as a plain refusal. */
const ABOUT_ENTITIES = /entit/i;

type TokenRead = { readonly kind: 'found'; readonly token: string } | Exclude<ChatStart, { readonly kind: 'ready' }>;

/** Why a start that is not ready is not, for a send that finds no token. */
function whyOf(start: Exclude<TokenRead, { readonly kind: 'found' }>): string {
  return start.kind === 'credential-missing' ? `the credential ${start.name} is not saved` : start.reason;
}

function idsOf(result: unknown): readonly string[] {
  const id = isRecord(result) ? numberField(result, 'message_id') : undefined;
  return id === undefined ? [] : [String(id)];
}

/** What a send came to when the app took none of its parts. */
function untaken(answer: Exclude<ApiAnswer, { readonly kind: 'ok' }>, entities: readonly Entity[]): ChatSend {
  if (answer.kind === 'none') {
    return { kind: 'unknown', reason: answer.reason };
  }
  return answer.status === 429
    ? { kind: 'retry-after', seconds: answer.retryAfter ?? DEFAULT_WAIT_SECONDS }
    : { kind: 'refused', reason: answer.reason, marks: answer.status === 400 && entities.length > 0 && ABOUT_ENTITIES.test(answer.reason) };
}

/** The chat port over the Bot API: one bot, one private chat, sending only. */
export class TelegramChat implements ChatPort {
  private readonly deps: ChatDeps;
  private readonly config: TelegramConfig;
  private readonly client: BotClient;
  /** The token the last read found, so a run that starts and then sends asks the store once. */
  private held: string | undefined;

  constructor(deps: ChatDeps, config: TelegramConfig) {
    this.deps = deps;
    this.config = config;
    this.client = new BotClient(deps.http, deps.scanner);
  }

  readonly start = async (): Promise<ChatStart> => {
    const read = await this.readToken();
    if (read.kind !== 'found') {
      return read;
    }
    const answer = await this.client.call(read.token, 'getMe', {});
    switch (answer.kind) {
      case 'ok':
        return { kind: 'ready', credential: chatCredentialDigest(read.token) };
      case 'none':
        return { kind: 'unreachable', reason: answer.reason };
      case 'refused':
        return { kind: TOKEN_REFUSED.includes(answer.status) ? 'credential-refused' : 'unreachable', reason: answer.reason };
    }
  };

  readonly send = async (body: ChatBody): Promise<ChatSend> => {
    const { chat } = this.config;
    if (chat === undefined) {
      return { kind: 'failed', reason: 'no private chat is configured' };
    }
    const read: TokenRead = this.held === undefined ? await this.readToken() : { kind: 'found', token: this.held };
    if (read.kind !== 'found') {
      return { kind: 'failed', reason: whyOf(read) };
    }
    const parts = splitBody(body, LIMITS);
    return parts.length === 0 ? { kind: 'failed', reason: 'the message holds no text' } : this.sendParts(read.token, chat, parts);
  };

  /** Replies are slice 3's (#2473): until then there are none. */
  readonly poll = (cursor: string | undefined): Promise<ChatPage> => Promise.resolve({ replies: [], cursor: cursor ?? '' });

  /** Sends each part in turn, by the rule on ChatSend: once one has arrived, no answer lets core send the body again. */
  private async sendParts(token: string, chat: number, parts: readonly ChatBody[]): Promise<ChatSend> {
    const messageIds: string[] = [];
    let unformatted = false;
    for (const [arrived, part] of parts.entries()) {
      const entities = entitiesOf(part.marks);
      let answer = await this.sendPart(token, chat, part.text, entities);
      if (arrived > 0 && entities.length > 0 && answer.kind === 'refused' && answer.status === 400) {
        answer = await this.sendPart(token, chat, part.text, []);
        unformatted ||= answer.kind === 'ok';
      }
      if (answer.kind !== 'ok') {
        return arrived === 0 ? untaken(answer, entities) : { kind: 'unknown', reason: `${arrived} of ${parts.length} parts arrived; for the next, ${answer.reason}` };
      }
      messageIds.push(...idsOf(answer.result));
    }
    return { kind: 'sent', messageIds, ...(unformatted ? { unformatted } : {}) };
  }

  /** One message (Bot API, sendMessage), with no parse mode, so no text needs escaping, and no preview, so no server fetches a notice's links. */
  private sendPart(token: string, chat: number, text: string, entities: readonly Entity[]): Promise<ApiAnswer> {
    return this.client.call(token, 'sendMessage', {
      chat_id: chat,
      text,
      ...(entities.length === 0 ? {} : { entities }),
      link_preview_options: { is_disabled: true },
    });
  }

  private async readToken(): Promise<TokenRead> {
    const { credentials } = this.deps;
    const name = credentials.prefix;
    this.held = undefined;
    const read = await credentials.read(name);
    switch (read.kind) {
      case 'missing':
        return { kind: 'credential-missing', name };
      case 'failed':
        return { kind: 'credential-locked', reason: read.reason };
      case 'found':
        if (!isTokenShaped(read.secret)) {
          return { kind: 'credential-refused', reason: `what is saved as ${name} holds characters no bot token has, so it was not sent` };
        }
        this.held = read.secret;
        return { kind: 'found', token: read.secret };
    }
  }
}

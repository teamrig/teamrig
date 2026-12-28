import { isRecord, numberField, recordField, stringField, type HttpClient, type HttpResult, type JsonRecord, type SecretScanner } from '../../../plugin-api/index.ts';
import { API_HOST } from './declaration.ts';

/**
 * The Bot API as the connector calls it. The token is part of every request's address, so this file alone builds one,
 * and every reason it gives is checked for the token and for any address first.
 */

/**
 * What a call came to. `refused` is a 4xx, the app's no: the call did nothing. `none` is no answer, a server error or
 * an answer that does not read, so the call may have been carried out.
 */
export type ApiAnswer =
  | { readonly kind: 'ok'; readonly result: unknown }
  | { readonly kind: 'refused'; readonly status: number; readonly reason: string; /** Seconds, when the app named them. */ readonly retryAfter?: number }
  | { readonly kind: 'none'; readonly reason: string };

/**
 * A bot's token: the bot's id in digits, one colon, then its secret half. Any other text is not sent: it could change the
 * address it is put into, or be another service's key saved under this name by mistake.
 */
const TOKEN = /^\d+:[A-Za-z0-9_-]+$/;

export function isTokenShaped(token: string): boolean {
  return TOKEN.test(token);
}

const LEFT_OUT = 'its words are left out, as they held an address';

function parsed(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}

/** `text` with any secret shape redacted, or fixed words when it holds an address, the token or the token's secret half. */
function cleaned(text: string, token: string, scanner: SecretScanner): string {
  const secret = token.slice(token.indexOf(':') + 1);
  return text.includes(secret) || text.includes('://') ? LEFT_OUT : scanner.redact(text);
}

function refusalOf(status: number, body: unknown, clean: (text: string) => string): ApiAnswer {
  const said = isRecord(body) ? stringField(body, 'description') : undefined;
  const parameters = isRecord(body) ? recordField(body, 'parameters') : undefined;
  const retryAfter = parameters === undefined ? undefined : numberField(parameters, 'retry_after');
  return {
    kind: 'refused',
    status,
    reason: `it answered ${status}${said === undefined ? '' : `: ${clean(said)}`}`,
    ...(retryAfter === undefined || retryAfter <= 0 ? {} : { retryAfter }),
  };
}

function read(result: HttpResult, clean: (text: string) => string): ApiAnswer {
  if (result.kind === 'failed') {
    return { kind: 'none', reason: clean(result.reason) };
  }
  const body = parsed(result.body);
  if (result.status >= 400 && result.status < 500) {
    return refusalOf(result.status, body, clean);
  }
  return result.status === 200 && isRecord(body) && body['ok'] === true
    ? { kind: 'ok', result: body['result'] }
    : { kind: 'none', reason: `it answered ${result.status} with nothing that says what came of the request` };
}

export class BotClient {
  private readonly http: HttpClient;
  private readonly scanner: SecretScanner;

  constructor(http: HttpClient, scanner: SecretScanner) {
    this.http = http;
    this.scanner = scanner;
  }

  /** Calls `method` as the bot of `token`, which must be token-shaped. */
  async call(token: string, method: 'getMe' | 'sendMessage', payload: JsonRecord): Promise<ApiAnswer> {
    const result = await this.http.send({
      method: 'POST',
      url: `https://${API_HOST}/bot${token}/${method}`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return read(result, (text) => cleaned(text, token, this.scanner));
  }
}

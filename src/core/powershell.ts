/** One run of Windows PowerShell on a script: the program and its arguments, read by no shell. */
export interface PowerShellRequest {
  readonly program: string;
  readonly args: readonly string[];
}

/**
 * Windows PowerShell running `script`, with no profile and no prompts. -EncodedCommand takes the script as
 * UTF-16LE base64, so it needs no quoting through the command line and keeps every character it holds.
 */
export function powerShellRequest(script: string): PowerShellRequest {
  return {
    program: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
  };
}

/** The first line of a stderr Windows PowerShell wrote as CLIXML. */
const CLIXML_HEADER = '#< CLIXML';

/** One error line in CLIXML: `<S S="Error">text</S>`. */
const CLIXML_ERROR = /<S S="Error">([^<]*)<\/S>/gu;

/** A character CLIXML escapes as `_xHHHH_`: a line break, a control character, or the `_` of a literal `_x`. */
const CLIXML_ESCAPE = /_x([0-9A-Fa-f]{4})_/gu;

const XML_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * The error text Windows PowerShell wrote on stderr, as a person reads it. Run with -EncodedCommand and its stderr
 * redirected, PowerShell writes every error record, and every progress record (such as the "Preparing modules for first
 * use" a fresh profile's first run shows), as CLIXML, so the stderr's first line is only `#< CLIXML` (T6603). That form
 * gives its error lines joined, progress left out; any other stderr comes back as it is.
 */
export function powerShellErrorText(stderr: string): string {
  const text = stderr.trimStart();
  if (!text.startsWith(CLIXML_HEADER)) {
    return stderr;
  }
  return [...text.matchAll(CLIXML_ERROR)].map((match) => decodeClixml(match[1] ?? '')).join('');
}

function decodeClixml(text: string): string {
  return text
    .replace(/&(amp|lt|gt|quot|apos);/gu, (whole: string, name: string) => XML_ENTITIES[name] ?? whole)
    .replace(CLIXML_ESCAPE, (_whole: string, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

/**
 * Makes Windows PowerShell write what a script prints as UTF-8. Left alone, its console writes in the OEM code page,
 * where a character such as `§` becomes the control byte 0x15, and JSON holding it no longer parses: one such command
 * line on the host broke every process listing (T2947).
 */
export const UTF8_OUTPUT = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ';

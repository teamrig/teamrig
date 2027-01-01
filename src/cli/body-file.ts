import { resolve } from 'node:path';
import type { KitConfig } from '../config/types.ts';
import { secretRulesOf } from '../secret-guard/rules.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';
import { secretFilesOf } from './secret-files.ts';

/** The mark some Windows editors write first in a UTF-8 file; it is no part of the text. */
const BYTE_ORDER_MARK = '\ufeff';

/**
 * The text of the `--body-file` at `given`, resolved from the working folder, its byte-order mark dropped. A file the
 * secret guard keeps sessions from reading (secretGuard.paths with the defaults) is refused before it is read: the
 * guard sees a teamrig argument, not a file read, so without this the CLI would post a key file the text checks find
 * no shape in. The refusal names the flag, never the file's text.
 */
export async function bodyFileOf(given: string, runtime: CliRuntime, config: KitConfig): Promise<string> {
  const path = resolve(runtime.cwd, given);
  if (secretRulesOf(config.secretGuard, runtime.userHome, runtime.platform, secretFilesOf(runtime)).paths.listed(path)) {
    throw new RefusedError(`--body-file names a file the secret guard keeps (secretGuard.paths): ${given} is never read or posted`);
  }
  const text = await runtime.files.read(path);
  if (text === undefined) {
    throw new RefusedError(`no file ${path}: --body-file takes the file holding the new body`);
  }
  return text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text;
}

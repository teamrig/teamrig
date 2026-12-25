import { staticWord } from '../push-guard/launchers.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { readOptions, subcommandOf } from './runners.ts';

/** uv's options that take a value, before `run` and after it (uv 0.11.21's help, and the ones its help leaves out). */
const UV_VALUED: ReadonlySet<string> = new Set([
  ...['--cache-dir', '--color', '--allow-insecure-host', '--directory', '--project', '--config-file'],
  ...['--extra', '--no-extra', '--group', '--no-group', '--only-group', '--no-editable-package', '--env-file', '-w', '--with', '--with-editable', '--with-requirements'],
  ...['--package', '-p', '--python', '--python-platform', '--index', '--default-index', '-i', '--index-url', '--extra-index-url', '-f', '--find-links', '--index-strategy'],
  ...['--keyring-provider', '-P', '--upgrade-package', '--upgrade-group', '--resolution', '--prerelease', '--fork-strategy', '--exclude-newer', '--exclude-newer-package'],
  ...['--no-sources-package', '--reinstall-package', '--link-mode', '-C', '--config-setting', '--config-settings-package', '--no-build-isolation-package', '--no-build-package'],
  ...['--no-binary-package', '--refresh-package'],
  ...['--python-preference', '--python-fetch', '--preview-features', '--preview-feature', '--trusted-host', '--config-settings', '--max-recursion-depth'],
]);

/**
 * The words of the command `uv run` starts, in the folder `--directory` names; empty for any other uv call. uv hands
 * python a `-m` module, a `--script`, its stdin (`-`) and a `.py` file, and starts any other command as written.
 */
export function uvRunWords(args: readonly ShellWord[]): readonly ShellWord[] {
  const { name, rest, options } = subcommandOf(args, UV_VALUED);
  if (name !== 'run') {
    return [];
  }
  const run = readOptions(rest, UV_VALUED);
  // A lone `-` is the script on stdin, though it reads as an option.
  const command = run.flags.has('-') ? [staticWord('-'), ...run.rest] : run.rest;
  const [head] = command;
  if (head === undefined) {
    return [];
  }
  const given = (...names: readonly string[]): boolean => names.some((flag) => run.flags.has(flag));
  const module = given('-m', '--module');
  const python = module || given('-s', '--script') || (!head.dynamic && (head.text === '-' || /\.pyw?$/i.test(head.text)));
  const words = python ? [staticWord('python'), ...(module ? [staticWord('-m')] : []), ...command] : command;
  const folder = run.values.get('--directory') ?? options.values.get('--directory');
  return folder === undefined ? words : [staticWord('env'), staticWord('-C'), folder, ...words];
}

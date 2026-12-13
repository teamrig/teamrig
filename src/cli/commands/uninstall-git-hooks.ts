import { KIT_NAME } from '../../core/home.ts';
import { withoutBlock, type BlockRemoval } from '../../git-hooks/hook-block.ts';
import { NEW_SCRIPT_MODE } from '../../git-hooks/hooks-place.ts';
import { installRecordPath, readInstallRecord, saveInstallRecord, withHookBlock } from '../install-record.ts';
import type { CliRuntime } from '../runtime.ts';

/**
 * `kit uninstall`'s counterpart of install's git hooks step (T7021, security condition T6953 C4): in each hook script
 * the install record names, it takes out the block install put there and nothing else, the script keeping its mode. A
 * block whose lines differ from the recorded digest was changed by the person, so it stays and is named; a script
 * install made that holds nothing but its shebang once the block is out is removed. A script the person removed, or
 * one with no block left, is only dropped from the record. Every script is read and planned before anything is
 * written.
 */

/** One hook script install put a block into, as `kit uninstall` found it; `gone` when the script is no longer there. */
export interface HookRemoval {
  readonly file: string;
  readonly removal: BlockRemoval | { readonly kind: 'gone' };
}

/** Reads the record and each hook script it names, planning the removals before anything is written. */
export async function hookRemovals(runtime: CliRuntime, kitHome: string): Promise<readonly HookRemoval[]> {
  const record = await readInstallRecord(runtime.files, installRecordPath(kitHome));
  const removals: HookRemoval[] = [];
  for (const [file, recorded] of record.hooks) {
    const text = await runtime.files.read(file);
    removals.push({ file, removal: text === undefined ? { kind: 'gone' } : withoutBlock(text, recorded) });
  }
  return removals;
}

/** The line a preview prints for one script; undefined for a script that is gone. */
export function hookRemovalPreview({ file, removal }: HookRemoval, preview: string): string | undefined {
  switch (removal.kind) {
    case 'gone':
      return undefined;
    case 'absent':
      return `UNCHANGED ${file}: it holds no block of ${KIT_NAME}'s hook lines`;
    case 'edited':
      return edited(file);
    case 'removed':
      return `${preview} ${file}: ${removal.text === undefined ? `removed, as install made it and only its shebang is left` : `${KIT_NAME}'s hook lines removed`}`;
  }
}

function edited(file: string): string {
  return `UNCHANGED ${file}: its block of ${KIT_NAME}'s hook lines was changed since install, so it stays: take it out by hand`;
}

/**
 * Takes each planned block out, the script's mode put back after the write (the write leaves a new file's mode), and
 * drops every planned script from the record, read again here since the deny lines step wrote it. A script left as
 * it was is named; one whose mode could not be set back is named and makes the run fail, its block already out.
 * Returns false when any mode could not be set.
 */
export async function removeHookBlocks(runtime: CliRuntime, kitHome: string, plan: readonly HookRemoval[]): Promise<boolean> {
  let done = true;
  for (const { file, removal } of plan) {
    if (removal.kind === 'edited') {
      runtime.out.stdout(edited(file));
    } else if (removal.kind === 'removed') {
      done = (await removeBlock(runtime, file, removal.text)) && done;
    }
  }
  if (plan.length === 0) return done;
  const path = installRecordPath(kitHome);
  const record = plan.reduce((left, { file }) => withHookBlock(left, file, undefined), await readInstallRecord(runtime.files, path));
  await saveInstallRecord(runtime.files, path, record);
  return done;
}

/** Writes one script without its block, or removes it when `text` is undefined; false when its mode was not set back. */
async function removeBlock(runtime: CliRuntime, file: string, text: string | undefined): Promise<boolean> {
  if (text === undefined) {
    await runtime.files.remove(file);
    runtime.out.stdout(`REMOVED ${file}: install made it and only its shebang was left`);
    return true;
  }
  const mode = (await runtime.gitHooks.mode(file)) ?? NEW_SCRIPT_MODE;
  await runtime.files.write(file, text);
  if (!(await runtime.gitHooks.setMode(file, mode))) {
    runtime.out.stdout(`FAILED ${file}: ${KIT_NAME}'s hook lines are out, but its mode could not be set back to ${mode.toString(8)}, and git runs no hook script it may not execute`);
    return false;
  }
  runtime.out.stdout(`WROTE ${file}: ${KIT_NAME}'s hook lines removed`);
  return true;
}

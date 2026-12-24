import { KIT_NAME, resolveKitHome } from '../../core/home.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import { kitAutoUpdateChosen, kitAutoUpdateText, readKitAutoUpdate, type KitAutoUpdate } from '../../kit/kit-auto-update.ts';
import { KIT_CHANNELS } from '../../kit/kit-release.ts';
import { OWNER_PROOF_GESTURES } from '../../owner-proof/port.ts';
import { lookForTeam } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { askWord, askYes } from '../terminal-yes.ts';
import { indentedRun } from './install-indent.ts';
import { scopesOf, saveKey, teamRepos } from './key.ts';
import { chooseKitAutoUpdate } from './kit.ts';
import { DEFAULT_OWNER_KEY, enrolCommand, makeOwnerKey, pinOwnerKey, readyEnrolment, type EnrolmentLook, type KeyedAdapterId } from './owner-enrol.ts';

/**
 * How the inputs step meets each input: `preview` names what it would ask and writes nothing; `ask` asks the person,
 * who said the install's yes in their own terminal; `defaults` asks nobody (`--yes`): it writes the one input with a
 * safe default and leaves each that needs a person's hand as a PENDING line naming the command for later.
 */
export type InputsMode = 'preview' | 'ask' | 'defaults';

/** The channels a person picks from, the first the one followed unless they name another. */
const CHANNELS = ['stable', 'preview'] as const satisfies readonly (keyof typeof KIT_CHANNELS)[];

const [DEFAULT_CHANNEL] = CHANNELS;

/**
 * `teamrig install`'s inputs step: what a person chooses or holds, asked once after the yes rather than left for them
 * to find. Kit auto-update (on, the stable channel, by default) is the person's on every machine; a key per
 * owner of the team's repositories and the owner key belong to the team the run stands in, so outside one they are
 * a NOTE naming the command for later. A key is saved by the system store's own hidden prompt and the owner key made
 * by the system's own gesture, as `key add` and `owner enrol` do: no secret passes teamrig. Anything chosen before is
 * UNCHANGED and never asked again; an input skipped or left unanswered is a PENDING line with the command that does it.
 */
export async function inputsStep(runtime: CliRuntime, mode: InputsMode): Promise<ExitCode> {
  runtime.out.stdout('STEP inputs');
  const codes = [await autoUpdateInput(runtime, mode)];
  const found = await lookForTeam(runtime);
  if (found.kind === 'team') {
    codes.push(await repoKeyInputs(runtime, mode), await ownerKeyInput(runtime, mode));
  } else {
    const why = found.kind === 'none' ? 'no team here' : `${found.from} ${found.problem}`;
    runtime.out.stdout(`  NOTE ${why}: a team's repository keys and owner key are asked by ${KIT_NAME} key add <owner> and ${KIT_NAME} owner enrol in its project`);
  }
  return codes.every((code) => code === EXIT.ok) ? EXIT.ok : EXIT.failed;
}

/** Kit auto-update: asked only of a person who never chose, on by default. */
async function autoUpdateInput(runtime: CliRuntime, mode: InputsMode): Promise<ExitCode> {
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  if (await kitAutoUpdateChosen(runtime.files, kitHome)) {
    runtime.out.stdout(`  UNCHANGED kit auto-update is ${kitAutoUpdateText(await readKitAutoUpdate(runtime.files, kitHome))}, as chosen before`);
    return EXIT.ok;
  }
  const later = `${KIT_NAME} kit auto-update on --${WRITE_SWITCH}`;
  switch (mode) {
    case 'preview':
      runtime.out.stdout(`  ASK kit auto-update: whether a session start installs each new verified release itself, on (the ${DEFAULT_CHANNEL} channel) by default`);
      return EXIT.ok;
    case 'defaults':
      return indentedRun(runtime, (indented) => chooseKitAutoUpdate(indented, { kind: 'on', channel: DEFAULT_CHANNEL }));
    case 'ask': {
      const choice = await askedAutoUpdate(runtime);
      if (choice === undefined) {
        runtime.out.stdout(`  PENDING kit auto-update, unanswered: ${later}, or off`);
        return EXIT.ok;
      }
      return indentedRun(runtime, (indented) => chooseKitAutoUpdate(indented, choice));
    }
  }
}

async function askedAutoUpdate(runtime: CliRuntime): Promise<KitAutoUpdate | undefined> {
  const turn = await askWord(runtime, 'Kit auto-update: install each new verified release at session start?', ['on', 'off']);
  if (turn !== 'on') {
    return turn === 'off' ? { kind: 'off' } : undefined;
  }
  const channel = await askWord(runtime, 'Which channel?', CHANNELS);
  return channel === undefined ? undefined : { kind: 'on', channel };
}

/** A key for each owner of the team's repositories that has none saved. */
async function repoKeyInputs(runtime: CliRuntime, mode: InputsMode): Promise<ExitCode> {
  const repos = await teamRepos(runtime);
  if (repos.kind === 'unknown') {
    runtime.out.stdout(`  NOTE repository keys: ${repos.why}, so the team's repositories are not known; ${KIT_NAME} key add <owner> saves one`);
    return EXIT.ok;
  }
  if (repos.kind === 'none') {
    runtime.out.stdout('  UNCHANGED repository keys: the team names no repository');
    return EXIT.ok;
  }
  const owners = scopesOf([...repos.repos]).filter((scope) => !scope.scope.includes('/'));
  let code: ExitCode = EXIT.ok;
  for (const owner of owners) {
    const later = `${KIT_NAME} key add ${owner.scope}`;
    if ((await runtime.credentials.read(owner.credential)).kind === 'found') {
      runtime.out.stdout(`  UNCHANGED key for ${owner.scope} is saved as ${owner.credential}`);
      continue;
    }
    if (mode === 'preview') {
      runtime.out.stdout(`  ASK a key for ${owner.scope}, saved as ${owner.credential} by ${runtime.keys.keeper.label}'s own prompt`);
      continue;
    }
    if (mode === 'defaults' || !runtime.keys.terminal.interactive) {
      runtime.out.stdout(`  PENDING key for ${owner.scope}: ${later}`);
      continue;
    }
    if (!(await askYes(runtime, `Save a key for ${owner.scope} now?`))) {
      runtime.out.stdout(`  PENDING key for ${owner.scope}: ${later}`);
      continue;
    }
    if ((await indentedRun(runtime, (indented) => saveKey(indented, owner))) !== EXIT.ok) {
      code = EXIT.failed;
    }
  }
  return code;
}

/** The system's own owner proof adapter: each makes the owner's key with that system's gesture. */
export function ownerProofAdapterOf(platform: NodeJS.Platform): KeyedAdapterId | undefined {
  switch (platform) {
    case 'win32':
      return 'windows-hello';
    case 'darwin':
      return 'touch-id';
    case 'linux':
      return 'polkit';
    default:
      return undefined;
  }
}

/** The team read for an enrol, or why its config cannot take one, which install notes rather than fails on. */
async function enrolmentLookOf(runtime: CliRuntime, adapterId: KeyedAdapterId): Promise<EnrolmentLook | { readonly kind: 'refused'; readonly why: string }> {
  try {
    return await readyEnrolment(runtime, adapterId);
  } catch (error) {
    if (error instanceof RefusedError) {
      return { kind: 'refused', why: error.message };
    }
    throw error;
  }
}

/** What the owner key is for, said before the person is asked for it. */
export function ownerKeyPurpose(adapterId: KeyedAdapterId): string {
  return `the owner key signs a change only you may make, such as the budget or permissions, after your ${OWNER_PROOF_GESTURES[adapterId]}, so ${KIT_NAME} can tell your yes from a session's; it is optional`;
}

/**
 * The owner key: asked only where the team has none on record and this system's adapter can make one, after a line on
 * what it is for. It is optional, so a key the system cannot make, or a gesture declined or failed, is PENDING with
 * why, the fix and the skip, and the install goes on; only a config that could not be written fails the step.
 */
async function ownerKeyInput(runtime: CliRuntime, mode: InputsMode): Promise<ExitCode> {
  const adapterId = ownerProofAdapterOf(runtime.platform);
  if (adapterId === undefined) {
    runtime.out.stdout(`  n/a owner key: no owner proof adapter is known on ${runtime.platform}`);
    return EXIT.ok;
  }
  const look = await enrolmentLookOf(runtime, adapterId);
  switch (look.kind) {
    case 'refused':
      runtime.out.stdout(`  NOTE owner key: ${look.why}`);
      return EXIT.ok;
    case 'held':
      runtime.out.stdout('  UNCHANGED owner key: the team has one on record');
      return EXIT.ok;
    case 'unavailable':
      runtime.out.stdout(`  PENDING owner key: ${look.why}`);
      return EXIT.ok;
    case 'ready':
      break;
  }
  const { ready } = look;
  const later = enrolCommand(adapterId);
  switch (mode) {
    case 'preview':
      runtime.out.stdout(`  ASK the owner key, made by ${adapterId} after the owner's gesture and pinned in the team config`);
      runtime.out.stdout(`  NOTE ${ownerKeyPurpose(adapterId)}`);
      return EXIT.ok;
    case 'defaults':
      runtime.out.stdout(`  PENDING owner key: ${later}`);
      return EXIT.ok;
    case 'ask': {
      runtime.out.stdout(`  NOTE ${ownerKeyPurpose(adapterId)}`);
      if (!(await askYes(runtime, `Enrol the owner key with ${adapterId} now?`))) {
        runtime.out.stdout(`  PENDING owner key: ${later}`);
        return EXIT.ok;
      }
      const made = await makeOwnerKey(ready, DEFAULT_OWNER_KEY);
      if (made.kind === 'not-made') {
        runtime.out.stdout(`  PENDING owner key: ${made.why}`);
        return EXIT.ok;
      }
      return indentedRun(runtime, async (indented) => {
        try {
          return await pinOwnerKey(indented, ready, made.key);
        } catch (error) {
          if (error instanceof RefusedError) {
            indented.out.stdout(`FAILED ${error.message}`);
            return EXIT.failed;
          }
          throw error;
        }
      });
    }
  }
}

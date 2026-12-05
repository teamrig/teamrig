import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { KIT_CLONES_FOLDER } from '../core/home.ts';
import type { Mutex } from '../core/lock.ts';
import type { ProgramRunner } from '../core/program-runner.ts';
import { compareVersions, parseVersion } from '../core/release-version.ts';
import { checkAttestation } from './kit-attestation.ts';
import { channelReleaseOf, cloneRelease, KIT_CHANNELS, listChannel, type KitChannel, type KitRelease, type KitReleaseGit } from './kit-release.ts';
import type { KitTree } from './kit-tree.ts';
import { installKitVersion, readKitCurrent, type KitInstallOutcome, type KitSource } from './kit-versions.ts';

/**
 * Installing a kit channel's newest release by its tag (T5784, T6180): find the release at the head of the channel's
 * branch, clone it by that tag, check the clone is the tag's commit and that the release workflow attested its
 * integrity list, then install it as `kit install` does. `teamrig kit update` runs it for the person, and
 * `teamrig kit auto-install` for a session start the person let install releases by itself.
 */

/** Where release `a` stands to `b`: negative before, zero the same, positive after; a version neither parses as is after. */
export function releaseOrder(a: string, b: string): number {
  const wanted = parseVersion(a);
  const held = parseVersion(b);
  return wanted === undefined || held === undefined ? 1 : compareVersions(wanted, held);
}

/** Where a release installed from the channel came from, as the kit home's record names it. */
export function releaseSource(release: KitRelease): KitSource {
  return { kind: 'github-release', tag: release.tag, commit: release.commit };
}

/** The ports finding the channel's release takes: git, and the kit home whose current it is weighed against. */
export interface KitUpdateFindPorts {
  readonly git: KitReleaseGit;
  readonly files: Pick<Files, 'read'>;
  readonly kitHome: string;
}

/** The channel's newest release weighed against current. */
export type KitUpdateFound =
  /** The channel could not be read, or its head carries no release tag. */
  | { readonly kind: 'failed'; readonly why: string }
  /** The release is older than current, which an update never moves down. */
  | { readonly kind: 'older'; readonly release: KitRelease; readonly current: string }
  /** Current is the release already. */
  | { readonly kind: 'current'; readonly release: KitRelease; readonly current: string }
  /** The release is newer than current, or no version is current. */
  | { readonly kind: 'newer'; readonly release: KitRelease; readonly current: string | undefined };

/** The channel's newest release, and where it stands to the version current names. */
export async function findKitUpdate(ports: KitUpdateFindPorts, channel: KitChannel): Promise<KitUpdateFound> {
  const branch = KIT_CHANNELS[channel];
  const listed = await listChannel(ports.git, branch);
  if (listed.kind === 'failed') return { kind: 'failed', why: listed.why };
  const found = channelReleaseOf(listed.text, branch);
  if (found.kind === 'none') return { kind: 'failed', why: `the ${channel} channel: ${found.why}` };
  const { release } = found;
  const current = (await readKitCurrent(ports.files, ports.kitHome))?.version;
  if (current === undefined) return { kind: 'newer', release, current };
  const order = releaseOrder(release.version, current);
  if (order < 0) return { kind: 'older', release, current };
  return order === 0 ? { kind: 'current', release, current } : { kind: 'newer', release, current };
}

/** The ports installing the release takes. */
export interface KitUpdatePorts {
  readonly git: KitReleaseGit;
  /** gh by its absolute path, which checks the attestation; undefined only when the person skipped that check. */
  readonly gh: string | undefined;
  readonly run: ProgramRunner;
  readonly files: Files;
  readonly tree: KitTree;
  readonly kitHome: string;
  /** This process, which names the clone's folder so two runs never clone into one. */
  readonly pid: number;
  /** The kit home's install lock. */
  readonly lock: Mutex;
}

/** What installing the release did. */
export type KitUpdateApplied =
  /** The clone or its attestation check failed; nothing written. */
  | { readonly kind: 'failed'; readonly why: string }
  /** The install ran: `sha256` is the attested list's digest, undefined when the check was skipped. */
  | { readonly kind: 'applied'; readonly sha256: string | undefined; readonly outcome: KitInstallOutcome };

/** The folder of the kit home's clones folder (`install/`, which the install guard keeps) a run clones into, removed before and after. */
export function kitUpdateCloneFolder(kitHome: string, pid: number): string {
  return join(kitHome, KIT_CLONES_FOLDER, `kit-update-${pid}`);
}

/**
 * Clones `release` by its tag, checks its attestation unless `gh` is undefined, and installs it: current moves to it
 * unless a pin holds it. The clone is removed however it ends.
 */
export async function applyKitUpdate(ports: KitUpdatePorts, release: KitRelease): Promise<KitUpdateApplied> {
  const folder = kitUpdateCloneFolder(ports.kitHome, ports.pid);
  await ports.tree.removeFolder(folder);
  try {
    const clone = await cloneRelease(ports.git, release, folder);
    if (clone.kind === 'failed') return clone;
    let sha256: string | undefined;
    if (ports.gh !== undefined) {
      const check = await checkAttestation({ gh: ports.gh, run: ports.run, files: ports.files }, release, clone.pluginRoot, folder);
      if (check.kind === 'failed') return check;
      sha256 = check.sha256;
    }
    const outcome = await installKitVersion({
      files: ports.files,
      tree: ports.tree,
      kitHome: ports.kitHome,
      from: clone.pluginRoot,
      version: release.version,
      source: releaseSource(release),
      lock: ports.lock,
    });
    return { kind: 'applied', sha256, outcome };
  } finally {
    await ports.tree.removeFolder(folder);
  }
}

import { join } from 'node:path';
import type { Files } from '../../src/core/files.ts';
import type { HttpClient } from '../../src/core/http.ts';
import type { ProgramRequest, ProgramRunner } from '../../src/core/program-runner.ts';
import { CLIENT_MANIFEST, clientFileHash, parseClientManifest } from '../../src/exec/client-integrity.ts';
import { KIT_RELEASE_REF } from '../../src/kit/kit-attestation.ts';
import { KIT_RELEASE_REPO, runFailure } from '../../src/kit/kit-release.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { isRecord, recordField, stringField } from '../lib/guards.ts';
import { checkReleaseAttestation, PROVENANCE_PREDICATE, repositorySlug } from './gh-attestation.ts';
import { INSTALL_SCRIPT, NPM_REGISTRY, PACKAGE_BIN, PACKAGE_NAME, PACKED_FILES, packedTarballOf, versionParts } from './npm-publish.ts';

/**
 * Watches the npm package `teamrig` for a version our publish job did not make (T6592 a, T6803). Run
 * by .github/workflows/release-promote.yml's `npm-watch` job after each promote run, with a read-only token: it
 * publishes and writes nothing. It checks every version a dist-tag names and every version published in the last
 * RECENT_HOURS; for each:
 * 1. it is MAJOR.MINOR.PATCH and this repository holds its release tag;
 * 2. npm's provenance for it verifies over the registry's tarball as signed by release-promote.yml on main, so a
 *    version published by hand or with a stolen credential fails;
 * 3. the tarball holds exactly the files the publish job packs, and its install script is the one the attested
 *    integrity list of that release holds (the check `kit update` makes).
 * It also finds a version npm's `time` lists as published within RECENT_HOURS that `versions` no longer holds, since npm
 * lets a version be unpublished for 72 hours and a rogue one could come and go between two runs, and a `maintainers`
 * list other than NPM_MAINTAINERS, since a new maintainer is the usual first step of an account takeover.
 * Any read that fails counts as a finding too: a watch that cannot see says so rather than passing.
 */

/** The workflow whose npm job alone publishes the package, as a path in the release repository. */
export const NPM_PUBLISH_WORKFLOW = '.github/workflows/release-promote.yml';

/**
 * The digest npm's provenance names its tarball by. gh hashes the file with sha256 unless told otherwise, finds no
 * subject of that digest in a bundle that holds only sha512, and fails every version as unsigned (T7149).
 */
export const NPM_PROVENANCE_DIGEST = 'sha512';

/** The version the owner published by hand to reserve the name (T6403), with no provenance. */
export const PLACEHOLDER_VERSION = '0.0.0';

/**
 * How far back a version's publish time puts it in the watch. GitHub ran the hourly schedule only 2 or 3 times a day
 * (T6269), so a day of missed runs still leaves each new version read at least once.
 */
export const RECENT_HOURS = 48;

/**
 * The npm accounts that may publish the package, by name; the watch never reads or prints their e-mail. A change here
 * goes through review like any code, so a maintainer added on npm alone is a finding.
 */
export const NPM_MAINTAINERS: readonly string[] = ['generala6'];

/** The keys of npm's `time` that are no version: when the package was made, last changed, or wholly unpublished. */
const TIME_KEYS: ReadonlySet<string> = new Set(['created', 'modified', 'unpublished']);

/** The programs the watch runs, each started without a shell, the registry reads and the files it writes. */
export interface NpmWatchPorts {
  readonly run: ProgramRunner;
  readonly npm: string;
  readonly gh: string;
  readonly git: string;
  readonly tar: string;
  /** The registry's reads, over https only. */
  readonly http: HttpClient;
  readonly files: Pick<Files, 'read' | 'write' | 'makeFolder'>;
  readonly print: (line: string) => void;
}

export interface NpmWatchInput {
  /** A checkout of this repository holding the release tags, read as data only. */
  readonly repoRoot: string;
  /** An empty folder outside the checkout, so no .npmrc of its is in npm's reach. */
  readonly scratch: string;
  readonly now: Date;
}

/** What the watch found: the versions it checked, and each finding, empty when every version is ours. */
export interface NpmWatchResult {
  readonly checked: readonly string[];
  readonly findings: readonly string[];
}

/**
 * What `npm view teamrig --json` says the watch reads: each dist-tag's version, each version, when each version was
 * published (an unpublished one too), and the maintainers' names.
 */
export interface PackageView {
  readonly distTags: ReadonlyMap<string, string>;
  readonly versions: readonly string[];
  readonly published: ReadonlyMap<string, string>;
  readonly maintainers: readonly string[];
}

class Finding extends Error {
  override readonly name = 'Finding';
}

function stringMap(record: Readonly<Record<string, unknown>> | undefined): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const [key, value] of Object.entries(record ?? {})) if (typeof value === 'string') map.set(key, value);
  return map;
}

/** The view from `npm view <package> --json`, or undefined when the text is not one package's view. */
export function packageViewOf(text: string): PackageView | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const listed: unknown = value['versions'];
  // npm prints a one-version package's list as that version alone.
  const versions = typeof listed === 'string' ? [listed] : Array.isArray(listed) ? listed.filter((entry) => typeof entry === 'string') : undefined;
  const distTags = stringMap(recordField(value, 'dist-tags'));
  if (versions === undefined || distTags.size === 0) return undefined;
  return { distTags, versions, published: stringMap(recordField(value, 'time')), maintainers: maintainerNames(value['maintainers']) };
}

/**
 * The names of npm's maintainers list, which `npm view --json` prints as `name <e-mail>` and the registry as
 * `{ name, email }`; the e-mail is dropped. An entry of neither shape reads as its JSON, so it can never match a name.
 */
function maintainerNames(listed: unknown): readonly string[] {
  if (!Array.isArray(listed)) return [];
  return listed.map((entry: unknown) => {
    if (typeof entry === 'string') return entry.split(' <')[0]?.trim() ?? '';
    return (isRecord(entry) ? stringField(entry, 'name') : undefined) ?? JSON.stringify(entry);
  });
}

/** The versions npm's `time` lists as published within RECENT_HOURS of `now` that `versions` no longer holds. */
export function unpublishedVersions(view: PackageView, now: Date): readonly string[] {
  const since = now.getTime() - RECENT_HOURS * 3_600_000;
  return [...view.published].flatMap(([version, at]) => {
    const time = Date.parse(at);
    return TIME_KEYS.has(version) || view.versions.includes(version) || Number.isNaN(time) || time < since ? [] : [version];
  });
}

/** The finding for a maintainers list other than NPM_MAINTAINERS, by name only; undefined when it is exactly that list. */
export function maintainersFinding(view: PackageView): string | undefined {
  const added = view.maintainers.filter((name) => !NPM_MAINTAINERS.includes(name));
  const missing = NPM_MAINTAINERS.filter((name) => !view.maintainers.includes(name));
  if (added.length === 0 && missing.length === 0) return undefined;
  const said = [added.length > 0 ? `adds ${added.join(', ')}` : '', missing.length > 0 ? `lacks ${missing.join(', ')}` : ''].filter((part) => part !== '');
  return `${PACKAGE_NAME}'s npm maintainers ${said.join(' and ')}, against the reviewed list ${NPM_MAINTAINERS.join(', ')}`;
}

/** The versions to check: each a dist-tag names, then each published within RECENT_HOURS of `now`, once each. */
export function versionsToCheck(view: PackageView, now: Date): readonly string[] {
  const since = now.getTime() - RECENT_HOURS * 3_600_000;
  const recent = view.versions.filter((version) => {
    const at = Date.parse(view.published.get(version) ?? '');
    return !Number.isNaN(at) && at >= since;
  });
  return [...new Set([...view.distTags.values(), ...recent])];
}

/** The subject names of each statement gh's JSON output says it verified; empty when the text is no such output. */
export function verifiedSubjectNames(text: string): readonly string[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    const result = isRecord(entry) ? recordField(entry, 'verificationResult') : undefined;
    const listed: unknown = (result === undefined ? undefined : recordField(result, 'statement'))?.['subject'];
    return Array.isArray(listed) ? listed.flatMap((subject: unknown) => (isRecord(subject) ? (stringField(subject, 'name') ?? []) : [])) : [];
  });
}

/** The SLSA provenance bundle in npm's attestations answer for one version, or undefined when it holds none. */
export function provenanceBundleOf(text: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const listed: unknown = isRecord(value) ? value['attestations'] : undefined;
  if (!Array.isArray(listed)) return undefined;
  const found = listed.find((entry: unknown) => isRecord(entry) && stringField(entry, 'predicateType') === PROVENANCE_PREDICATE);
  const bundle = isRecord(found) ? recordField(found, 'bundle') : undefined;
  return bundle === undefined ? undefined : JSON.stringify(bundle);
}

/** The subject name npm's provenance gives a version: its package URL. */
export function npmSubjectName(version: string): string {
  return `pkg:npm/${PACKAGE_NAME}@${version}`;
}

async function runOrFind(ports: NpmWatchPorts, step: string, request: ProgramRequest): Promise<string> {
  const result = await ports.run(request);
  if (result.end.kind !== 'exited' || result.end.code !== 0) throw new Finding(runFailure(step, result.end, result.stderr));
  return result.stdout;
}

function npmRequest(ports: NpmWatchPorts, args: readonly string[]): ProgramRequest {
  return { program: ports.npm, args: [...args, '--registry', NPM_REGISTRY] };
}

function releaseSlug(): string {
  const slug = repositorySlug(KIT_RELEASE_REPO);
  if (slug === undefined) throw new Finding(`the release repository ${KIT_RELEASE_REPO} is no repository gh can check an attestation in`);
  return slug;
}

/** Downloads the registry's tarball of `version` and checks it holds exactly the files the publish job packs. */
async function downloadTarball(ports: NpmWatchPorts, version: string, folder: string): Promise<string> {
  const said = await runOrFind(ports, `npm pack ${PACKAGE_NAME}@${version}`, npmRequest(ports, ['pack', `${PACKAGE_NAME}@${version}`, '--pack-destination', folder, '--json', '--ignore-scripts']));
  const tarball = packedTarballOf(said);
  if (tarball === undefined) throw new Finding(`npm pack ${PACKAGE_NAME}@${version} printed no JSON naming one tarball`);
  if (tarball.files.join(',') !== PACKED_FILES.join(',')) throw new Finding(`${PACKAGE_NAME}@${version} holds ${tarball.files.join(', ')}, not exactly ${PACKED_FILES.join(', ')}`);
  return join(folder, tarball.filename);
}

/** Checks npm's provenance of the tarball: signed by the publish workflow on main of the release repository. */
async function checkProvenance(ports: NpmWatchPorts, version: string, tarball: string, folder: string): Promise<void> {
  const url = `${NPM_REGISTRY}-/npm/v1/attestations/${PACKAGE_NAME}@${version}`;
  const answer = await ports.http.send({ method: 'GET', url });
  if (answer.kind === 'failed') throw new Finding(`${PACKAGE_NAME}@${version}: the registry's attestations could not be read (${answer.reason})`);
  if (answer.status !== 200) throw new Finding(`${PACKAGE_NAME}@${version} has no provenance on the registry (${url} answered ${String(answer.status)})`);
  const bundle = provenanceBundleOf(answer.body);
  if (bundle === undefined) throw new Finding(`${PACKAGE_NAME}@${version}'s attestations hold no ${PROVENANCE_PREDICATE} provenance`);
  const bundlePath = join(folder, 'provenance.json');
  await ports.files.write(bundlePath, bundle);
  const slug = releaseSlug();
  const verified = await runOrFind(ports, `gh attestation verify of ${PACKAGE_NAME}@${version}`, {
    program: ports.gh,
    args: [
      'attestation',
      'verify',
      tarball,
      '--bundle',
      bundlePath,
      '--repo',
      slug,
      '--signer-workflow',
      `${slug}/${NPM_PUBLISH_WORKFLOW}`,
      '--source-ref',
      KIT_RELEASE_REF,
      '--deny-self-hosted-runners',
      '--predicate-type',
      PROVENANCE_PREDICATE,
      '--digest-alg',
      NPM_PROVENANCE_DIGEST,
      '--format',
      'json',
    ],
  });
  // gh matches the tarball by digest alone; the subject's name is what ties the provenance to this version.
  const names = verifiedSubjectNames(verified);
  if (names.length !== 1 || names[0] !== npmSubjectName(version)) {
    throw new Finding(`${PACKAGE_NAME}@${version}'s provenance names ${names.join(', ') || 'no subject'}, not exactly ${npmSubjectName(version)}`);
  }
}

/** Checks the tarball's install script is the one the attested integrity list of release v<version> holds. */
async function checkContent(ports: NpmWatchPorts, input: NpmWatchInput, version: string, tarball: string, folder: string): Promise<void> {
  const tag = `v${version}`;
  const commit = (await runOrFind(ports, `git rev-parse ${tag}`, { program: ports.git, args: ['-C', input.repoRoot, 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`] })).trim();
  const list = await runOrFind(ports, `git show ${tag}:${CLIENT_MANIFEST}`, { program: ports.git, args: ['-C', input.repoRoot, 'show', `${commit}:plugins/teamrig/${CLIENT_MANIFEST}`] });
  const pluginRoot = join(folder, 'release');
  await ports.files.write(join(pluginRoot, CLIENT_MANIFEST), list);
  const attested = await checkReleaseAttestation({ gh: ports.gh, run: ports.run, files: ports.files }, { tag, commit, version }, pluginRoot, folder);
  if (attested.kind === 'failed') throw new Finding(attested.why);
  const listed = parseClientManifest(list)?.get(INSTALL_SCRIPT);
  if (listed === undefined) throw new Finding(`${tag}'s integrity list holds no ${INSTALL_SCRIPT}`);
  const unpacked = join(folder, 'unpacked');
  // tar -C needs its folder to exist already.
  await ports.files.makeFolder(unpacked);
  await runOrFind(ports, `tar of ${PACKAGE_NAME}@${version}`, { program: ports.tar, args: ['-xzf', tarball, '-C', unpacked, `package/${PACKAGE_BIN}`] });
  const script = await ports.files.read(join(unpacked, 'package', PACKAGE_BIN));
  if (script === undefined) throw new Finding(`${PACKAGE_NAME}@${version} holds no ${PACKAGE_BIN}`);
  if (clientFileHash(script) !== listed) throw new Finding(`${PACKAGE_NAME}@${version}'s ${PACKAGE_BIN} is not the ${INSTALL_SCRIPT} ${tag}'s attested integrity list holds`);
}

async function checkVersion(ports: NpmWatchPorts, input: NpmWatchInput, view: PackageView, version: string): Promise<void> {
  if (version === PLACEHOLDER_VERSION) {
    const real = view.versions.filter((entry) => entry !== PLACEHOLDER_VERSION);
    if (real.length > 0) throw new Finding(`a dist-tag or a recent publish names the placeholder ${PLACEHOLDER_VERSION}, though ${PACKAGE_NAME}@${real.at(-1) ?? ''} exists`);
    return;
  }
  if (versionParts(version) === undefined) throw new Finding(`${PACKAGE_NAME}@${version} is no MAJOR.MINOR.PATCH version, which the publish job never makes`);
  const folder = join(input.scratch, version);
  // Made here rather than left to npm pack, so each version's files sit in a folder of its own.
  await ports.files.makeFolder(folder);
  const tarball = await downloadTarball(ports, version, folder);
  await checkProvenance(ports, version, tarball, folder);
  await checkContent(ports, input, version, tarball, folder);
}

/** Runs the watch; each version's finding is its own, so one bad version never hides another. */
export async function watchNpm(ports: NpmWatchPorts, input: NpmWatchInput): Promise<NpmWatchResult> {
  const viewed = await ports.run(npmRequest(ports, ['view', PACKAGE_NAME, '--json']));
  if (viewed.end.kind !== 'exited' || viewed.end.code !== 0) return { checked: [], findings: [runFailure(`npm view ${PACKAGE_NAME}`, viewed.end, viewed.stderr)] };
  const view = packageViewOf(viewed.stdout);
  if (view === undefined) return { checked: [], findings: [`npm view ${PACKAGE_NAME} printed no package view with dist-tags and versions`] };
  const checked = versionsToCheck(view, input.now);
  const findings: string[] = unpublishedVersions(view, input.now).map(
    (version) => `${PACKAGE_NAME}@${version} was published at ${view.published.get(version) ?? ''} and is gone from the registry's versions: unpublished since`,
  );
  const maintainers = maintainersFinding(view);
  if (maintainers !== undefined) findings.push(maintainers);
  for (const version of checked) {
    try {
      await checkVersion(ports, input, view, version);
      ports.print(`npm-watch: ${PACKAGE_NAME}@${version} is ours`);
    } catch (error) {
      if (!(error instanceof Finding)) throw error;
      findings.push(error.message);
    }
  }
  return { checked, findings };
}

/** What a result prints, and the exit code it ends with: 0 every version ours, 1 any finding. */
export function reportOf(result: NpmWatchResult): { readonly lines: readonly string[]; readonly code: number } {
  if (result.findings.length === 0) return { lines: [`npm-watch: every checked version is ours (${result.checked.join(', ')})`], code: EXIT_CLEAN };
  return { lines: result.findings.map((finding) => `npm-watch: ALARM: ${finding}`), code: EXIT_FINDINGS };
}

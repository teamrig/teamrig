import { isAbsolute, join, relative } from 'node:path';
import type { Files } from '../../src/core/files.ts';
import type { ProgramRequest, ProgramRunner } from '../../src/core/program-runner.ts';
import { CLIENT_MANIFEST, clientFileHash, parseClientManifest } from '../../src/exec/client-integrity.ts';
import { runFailure } from '../../src/kit/kit-release.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { isRecord, stringField } from '../lib/guards.ts';
import { checkReleaseAttestation } from './gh-attestation.ts';

/**
 * Publishes the npm package `teamrig`, whose one program is the install script, at the release stable installs read
 * (T6211, route verdict T6434 C1-C5). Run by .github/workflows/release-promote.yml's `npm` job, a job that can mint an
 * npm publish credential, so the only code it runs is main's: the stable release is read as data alone. In order, any
 * failure stopping it with nothing published:
 * 1. the bundled npm is new enough for trusted publishing (11.5.1), and the scratch folder lies outside both checkouts;
 * 2. stable's version against the registry's `latest`, compared as versions: equal is done already, older refused;
 * 3. stable's integrity list is the release workflow's own (the attestation check `kit update` makes), and the install
 *    script's sha256 is the list's;
 * 4. the package is written in the scratch folder from main's fixed fields, packed, and the pack holds exactly the
 *    expected files, with no install script and no dependency;
 * 5. that tarball is published with provenance, and the registry's integrity for the version is the tarball's: past
 *    the publish nothing is refused, since npm took it, so a read-back that fails says the publish is unconfirmed.
 */

/** The package name; the owner's 0.0.0 placeholder reserved it (T6403). */
export const PACKAGE_NAME = 'teamrig';

/** The registry every npm run names, so no .npmrc can send the package or its reads elsewhere. */
export const NPM_REGISTRY = 'https://registry.npmjs.org/';

/** The oldest npm that publishes through trusted publishing (GitHub OIDC). */
export const NPM_MIN_VERSION = '11.5.1';

/** The install script in a built plugin, as its integrity list keys it. */
export const INSTALL_SCRIPT = 'dist/install/install-teamrig.js';

/** The install script's name in the package, which its bin names. */
export const PACKAGE_BIN = 'install-teamrig.js';

/** The script's first line: an npm bin is started by the shell on Linux and macOS. */
export const NODE_LINE = '#!/usr/bin/env node';

/** Every file the pack must hold, sorted: npm always adds package.json, README and LICENSE; NOTICE goes with Apache-2.0. */
export const PACKED_FILES: readonly string[] = ['LICENSE', 'NOTICE', 'README.md', PACKAGE_BIN, 'package.json'];

/** The package.json keys that would run code at install or pull in other packages; the package has none of them. */
export const FORBIDDEN_KEYS: readonly string[] = [
  'scripts',
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'bundleDependencies',
  'bundledDependencies',
  'gypfile',
];

/** The README in main's tools that the package carries, and main's license files beside the plugin. */
export const README_TEMPLATE = 'tools/release/npm/README.md';
export const LICENSE_FILES: readonly string[] = ['LICENSE', 'NOTICE'];
const LICENSE_FOLDER = 'plugins/teamrig';

/** The programs the publish runs, each started without a shell, and the files it reads and writes. */
export interface NpmPublishPorts {
  readonly run: ProgramRunner;
  readonly npm: string;
  readonly gh: string;
  readonly git: string;
  readonly files: Pick<Files, 'read' | 'write'>;
  /** Waits before the registry is read again, since a version just published may take a moment to show. */
  readonly wait: (ms: number) => Promise<void>;
  readonly print: (line: string) => void;
}

export interface NpmPublishInput {
  /** The checkout of main, whose tools run and whose README and license files the package carries. */
  readonly mainRoot: string;
  /** The checkout of the stable release branch, read as data only. */
  readonly stableRoot: string;
  /** An empty folder outside both checkouts, so no .npmrc of theirs is in npm's reach. */
  readonly scratch: string;
  /** Does every check and the pack, and publishes nothing. */
  readonly dryRun: boolean;
}

export type NpmPublishResult =
  | { readonly kind: 'published'; readonly version: string; readonly integrity: string }
  | { readonly kind: 'packed'; readonly version: string; readonly integrity: string }
  | { readonly kind: 'current'; readonly version: string }
  /** npm accepted the publish, but the registry's read-back did not confirm the packed integrity. */
  | { readonly kind: 'unconfirmed'; readonly version: string; readonly integrity: string; readonly why: string }
  | { readonly kind: 'refused'; readonly why: string };

/**
 * The waits between reads of the registry for the version just published: 6 minutes in all. npm accepts a publish
 * well before the version shows: 0.561.0 and 0.567.0 showed about 2.6 minutes after `npm publish` returned (T7152),
 * so a short window called a good publish a failure. The whole job must still end inside its 10-minute limit in
 * release-promote.yml, about a minute and a half of which goes before the publish.
 */
export const VIEW_WAITS_MS: readonly number[] = [10_000, 20_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000];

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/u;

class Refusal extends Error {
  override readonly name = 'Refusal';
}

/** A version's MAJOR, MINOR and PATCH, or undefined for any other text (a pre-release included). */
export function versionParts(text: string): readonly [number, number, number] | undefined {
  const match = VERSION.exec(text.trim());
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Below zero when `left` is the older version, above zero the newer, zero equal; both must be versionParts'. */
export function compareVersions(left: readonly [number, number, number], right: readonly [number, number, number]): number {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** True when `path` is `folder` or lies inside it. */
export function isInside(path: string, folder: string): boolean {
  const from = relative(folder, path);
  return from === '' || (!from.startsWith('..') && !isAbsolute(from));
}

/** The package.json the package carries: main's fixed fields and stable's version, nothing that runs at install. */
export function packageJsonText(version: string): string {
  const manifest = {
    name: PACKAGE_NAME,
    version,
    description: "teamrig's installer: sets teamrig up for every AI CLI on this machine (npx teamrig install).",
    license: 'Apache-2.0',
    type: 'module',
    bin: { teamrig: PACKAGE_BIN },
    files: [PACKAGE_BIN, 'NOTICE'],
    engines: { node: '>=22' },
    // npm checks a provenance publish against this URL: it must name the repository the workflow runs in.
    repository: { type: 'git', url: 'git+https://github.com/teamrig/teamrig.git' },
    homepage: 'https://github.com/teamrig/teamrig#readme',
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Why a package.json text is not one this job publishes, or undefined when it is. */
export function packageProblem(text: string, version: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'package.json does not parse';
  }
  if (!isRecord(value)) return 'package.json is no object';
  if (stringField(value, 'name') !== PACKAGE_NAME) return `package.json names no package ${PACKAGE_NAME}`;
  if (stringField(value, 'version') !== version) return `package.json names no version ${version}`;
  const found = FORBIDDEN_KEYS.filter((key) => key in value);
  return found.length === 0 ? undefined : `package.json holds ${found.join(', ')}, which this package never has`;
}

/** What one `npm pack --json` says of the tarball it wrote. */
export interface PackedTarball {
  readonly filename: string;
  readonly integrity: string;
  readonly files: readonly string[];
}

/** The one tarball `npm pack --json` output names, or undefined when the text is no output of one pack. */
export function packedTarballOf(text: string): PackedTarball | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(value) || value.length !== 1) return undefined;
  const [entry]: unknown[] = value;
  if (!isRecord(entry)) return undefined;
  const filename = stringField(entry, 'filename');
  const integrity = stringField(entry, 'integrity');
  const listed: unknown = entry['files'];
  if (filename === undefined || integrity === undefined || !Array.isArray(listed)) return undefined;
  const files: string[] = [];
  for (const file of listed) {
    const path = isRecord(file) ? stringField(file, 'path') : undefined;
    if (path === undefined) return undefined;
    files.push(path);
  }
  return { filename, integrity, files: files.sort() };
}

async function runOrRefuse(ports: NpmPublishPorts, step: string, request: ProgramRequest): Promise<string> {
  const result = await ports.run(request);
  if (result.end.kind !== 'exited' || result.end.code !== 0) throw new Refusal(runFailure(step, result.end, result.stderr));
  return result.stdout.trim();
}

async function readOrRefuse(ports: NpmPublishPorts, path: string): Promise<string> {
  const text = await ports.files.read(path);
  if (text === undefined) throw new Refusal(`${path} is missing`);
  return text;
}

function npmRequest(ports: NpmPublishPorts, args: readonly string[]): ProgramRequest {
  return { program: ports.npm, args: [...args, '--registry', NPM_REGISTRY] };
}

/** The registry's `latest` version of the package, or undefined when the registry has no such package. */
async function registryLatest(ports: NpmPublishPorts): Promise<string | undefined> {
  const result = await ports.run(npmRequest(ports, ['view', PACKAGE_NAME, 'version']));
  if (result.end.kind === 'exited' && result.end.code === 0) return result.stdout.trim();
  if (/\bE404\b/u.test(result.stderr)) return undefined;
  throw new Refusal(runFailure(`npm view ${PACKAGE_NAME} version`, result.end, result.stderr));
}

function stableVersion(text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Refusal("stable's plugin.json does not parse");
  }
  const version = isRecord(value) ? stringField(value, 'version') : undefined;
  if (version === undefined || versionParts(version) === undefined) throw new Refusal("stable's plugin.json names no MAJOR.MINOR.PATCH version");
  return version;
}

async function checkNpm(ports: NpmPublishPorts, input: NpmPublishInput): Promise<void> {
  for (const root of [input.mainRoot, input.stableRoot]) {
    if (isInside(input.scratch, root)) throw new Refusal(`the scratch folder ${input.scratch} lies inside the checkout ${root}, in reach of its .npmrc`);
  }
  const npmVersion = await runOrRefuse(ports, 'npm --version', { program: ports.npm, args: ['--version'] });
  const [found, least] = [versionParts(npmVersion), versionParts(NPM_MIN_VERSION)];
  if (found === undefined || least === undefined || compareVersions(found, least) < 0) {
    throw new Refusal(`npm ${npmVersion} cannot publish through trusted publishing; it needs ${NPM_MIN_VERSION} or newer`);
  }
}

/** The install script's text, LF line ends as the build wrote it, once its sha256 is the attested list's. */
async function attestedScript(ports: NpmPublishPorts, input: NpmPublishInput, version: string): Promise<string> {
  const pluginRoot = join(input.stableRoot, 'plugins', 'teamrig');
  const commit = await runOrRefuse(ports, 'git rev-parse HEAD', { program: ports.git, args: ['-C', input.stableRoot, 'rev-parse', 'HEAD'] });
  const check = await checkReleaseAttestation({ gh: ports.gh, run: ports.run, files: ports.files }, { tag: `v${version}`, commit, version }, pluginRoot, join(input.scratch, 'attest'));
  if (check.kind === 'failed') throw new Refusal(check.why);
  ports.print(`npm-publish: v${version} (${commit}): its integrity list is attested by the release workflow (sha256 ${check.sha256})`);
  const manifest = parseClientManifest(await readOrRefuse(ports, join(pluginRoot, CLIENT_MANIFEST)));
  if (manifest === undefined) throw new Refusal(`v${version}'s integrity list is no list of file hashes`);
  const listed = manifest.get(INSTALL_SCRIPT);
  if (listed === undefined) throw new Refusal(`v${version}'s integrity list holds no ${INSTALL_SCRIPT}`);
  const script = await readOrRefuse(ports, join(pluginRoot, INSTALL_SCRIPT));
  if (clientFileHash(script) !== listed) throw new Refusal(`${INSTALL_SCRIPT} is not the file v${version}'s integrity list holds`);
  const text = script.replace(/\r\n/gu, '\n');
  if (text.split('\n')[0] !== NODE_LINE) throw new Refusal(`${INSTALL_SCRIPT} does not start with ${NODE_LINE}`);
  return text;
}

/** Writes the package folder, packs it and checks the pack; the tarball's path and what npm says of it. */
async function pack(ports: NpmPublishPorts, input: NpmPublishInput, version: string, script: string): Promise<PackedTarball & { readonly path: string }> {
  const folder = join(input.scratch, 'package');
  await ports.files.write(join(folder, 'package.json'), packageJsonText(version));
  await ports.files.write(join(folder, PACKAGE_BIN), script);
  await ports.files.write(join(folder, 'README.md'), await readOrRefuse(ports, join(input.mainRoot, README_TEMPLATE)));
  for (const name of LICENSE_FILES) await ports.files.write(join(folder, name), await readOrRefuse(ports, join(input.mainRoot, LICENSE_FOLDER, name)));
  const problem = packageProblem(await readOrRefuse(ports, join(folder, 'package.json')), version);
  if (problem !== undefined) throw new Refusal(problem);
  const said = await runOrRefuse(ports, 'npm pack', npmRequest(ports, ['pack', folder, '--pack-destination', input.scratch, '--json', '--ignore-scripts']));
  const tarball = packedTarballOf(said);
  if (tarball === undefined) throw new Refusal('npm pack printed no JSON naming one tarball');
  if (tarball.files.join(',') !== PACKED_FILES.join(',')) {
    throw new Refusal(`the pack holds ${tarball.files.join(', ')}, not exactly ${PACKED_FILES.join(', ')}`);
  }
  return { ...tarball, path: join(input.scratch, tarball.filename) };
}

/**
 * Reads the registry's integrity for `version` until it shows: undefined when it is the tarball's, else why the
 * publish npm accepted is not confirmed (another integrity, or the version not showing within VIEW_WAITS_MS).
 */
async function checkPublished(ports: NpmPublishPorts, version: string, integrity: string): Promise<string | undefined> {
  for (let tries = 1; ; tries += 1) {
    const result = await ports.run(npmRequest(ports, ['view', `${PACKAGE_NAME}@${version}`, 'dist.integrity']));
    const shown = result.end.kind === 'exited' && result.end.code === 0 ? result.stdout.trim() : '';
    if (shown !== '') {
      return shown === integrity ? undefined : `the registry's ${PACKAGE_NAME}@${version} has integrity ${shown}, not the packed ${integrity}`;
    }
    const wait = VIEW_WAITS_MS[tries - 1];
    if (wait === undefined) {
      const minutes = VIEW_WAITS_MS.reduce((sum, ms) => sum + ms, 0) / 60_000;
      return `the registry shows no ${PACKAGE_NAME}@${version} after ${String(tries)} reads over ${String(minutes)} minutes`;
    }
    await ports.wait(wait);
  }
}

async function publishSteps(ports: NpmPublishPorts, input: NpmPublishInput): Promise<NpmPublishResult> {
  await checkNpm(ports, input);
  const version = stableVersion(await readOrRefuse(ports, join(input.stableRoot, 'plugins', 'teamrig', '.claude-plugin', 'plugin.json')));
  const latest = await registryLatest(ports);
  const [mine, theirs] = [versionParts(version), latest === undefined ? undefined : versionParts(latest)];
  if (mine === undefined) throw new Refusal(`stable's version ${version} is no MAJOR.MINOR.PATCH`);
  if (latest !== undefined && theirs === undefined) throw new Refusal(`the registry's latest ${PACKAGE_NAME} is ${latest}, no MAJOR.MINOR.PATCH`);
  if (theirs !== undefined) {
    const order = compareVersions(mine, theirs);
    if (order === 0) return { kind: 'current', version };
    if (order < 0) throw new Refusal(`the registry's latest ${PACKAGE_NAME} is ${latest ?? ''}, newer than stable's ${version}: this job never publishes an older one`);
  }
  const script = await attestedScript(ports, input, version);
  const tarball = await pack(ports, input, version, script);
  if (input.dryRun) return { kind: 'packed', version, integrity: tarball.integrity };
  await runOrRefuse(ports, 'npm publish', npmRequest(ports, ['publish', tarball.path, '--access', 'public', '--provenance', '--ignore-scripts']));
  const unconfirmed = await checkPublished(ports, version, tarball.integrity);
  if (unconfirmed !== undefined) return { kind: 'unconfirmed', version, integrity: tarball.integrity, why: unconfirmed };
  return { kind: 'published', version, integrity: tarball.integrity };
}

/** Runs the publish; a failed step is a refusal saying why, never a throw. */
export async function publishToNpm(ports: NpmPublishPorts, input: NpmPublishInput): Promise<NpmPublishResult> {
  try {
    return await publishSteps(ports, input);
  } catch (error) {
    if (error instanceof Refusal) return { kind: 'refused', why: error.message };
    throw error;
  }
}

/**
 * What a result prints, and the exit code it ends with: 0 published, packed or already current, 1 refused or
 * unconfirmed. An unconfirmed publish never says nothing was published, since npm accepted it; npm-watch, in the same
 * workflow and hourly, checks every registry version's tarball against its attested release.
 */
export function reportOf(result: NpmPublishResult): { readonly line: string; readonly code: number } {
  switch (result.kind) {
    case 'published':
      return { line: `npm-publish: published teamrig@${result.version} (${result.integrity})`, code: EXIT_CLEAN };
    case 'packed':
      return { line: `npm-publish: dry run: teamrig@${result.version} packed (${result.integrity}), nothing published`, code: EXIT_CLEAN };
    case 'current':
      return { line: `npm-publish: teamrig@${result.version} is the registry's latest already; nothing to publish`, code: EXIT_CLEAN };
    case 'unconfirmed':
      return {
        line: `npm-publish: UNCONFIRMED: npm accepted teamrig@${result.version} (packed ${result.integrity}), but ${result.why}; npm-watch checks its tarball against the attested release`,
        code: EXIT_FINDINGS,
      };
    case 'refused':
      return { line: `npm-publish: REFUSED, nothing published: ${result.why}`, code: EXIT_FINDINGS };
  }
}

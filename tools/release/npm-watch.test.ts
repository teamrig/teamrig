import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import type { ProgramRequest, ProgramResult } from '../../src/core/program-runner.ts';
import { CLIENT_MANIFEST, clientFileHash } from '../../src/exec/client-integrity.ts';
import { attestedListName, KIT_RELEASE_REF } from '../../src/kit/kit-attestation.ts';
import { PROVENANCE_PREDICATE } from './gh-attestation.ts';
import { FakeHttp } from '../../src/testing/fake-http.ts';
import { MemoryFiles } from '../../src/testing/memory-files.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import { INSTALL_SCRIPT, NODE_LINE, NPM_REGISTRY, PACKAGE_BIN, PACKED_FILES } from './npm-publish.ts';
import {
  maintainersFinding,
  NPM_MAINTAINERS,
  NPM_PUBLISH_WORKFLOW,
  npmSubjectName,
  packageViewOf,
  PLACEHOLDER_VERSION,
  provenanceBundleOf,
  RECENT_HOURS,
  reportOf,
  unpublishedVersions,
  verifiedSubjectNames,
  versionsToCheck,
  watchNpm,
  type NpmWatchInput,
  type NpmWatchPorts,
} from './npm-watch.ts';

const REPO = join('/work', 'repo');
const SCRATCH = join('/runner', 'tmp', 'teamrig-npm-watch-1');
const NOW = new Date('2026-12-09T12:00:00Z');
const RECENT = '2026-12-09T08:00:00.000Z';
const OLD = '2026-11-01T08:00:00.000Z';
const VERSION = '0.540.0';
const COMMIT = 'c'.repeat(40);
const SCRIPT = `${NODE_LINE}\nconsole.log('install');\n`;
const OTHER_HASH = 'a'.repeat(64);
const BUNDLE = { mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json', verificationMaterial: {} };

const folderOf = (version: string): string => join(SCRATCH, version);
const tarballOf = (version: string): string => join(folderOf(version), `teamrig-${version}.tgz`);
const unpackedScriptOf = (version: string): string => join(folderOf(version), 'unpacked', 'package', PACKAGE_BIN);

function listText(script: string): string {
  return `${JSON.stringify({ files: { [INSTALL_SCRIPT]: clientFileHash(script), 'dist/cli/main.js': OTHER_HASH } }, null, 2)}\n`;
}

/** How `npm view --json` prints a maintainer: the name, then the e-mail the watch must never repeat. */
const maintainerLine = (name: string): string => `${name} <${name}@example.com>`;
const OUR_MAINTAINERS = NPM_MAINTAINERS.map(maintainerLine);

function viewText(distTags: Readonly<Record<string, string>>, time: Readonly<Record<string, string>>, extra: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({ name: 'teamrig', 'dist-tags': distTags, versions: Object.keys(time), time: { created: OLD, modified: RECENT, ...time }, maintainers: OUR_MAINTAINERS, ...extra });
}

function packOutput(version: string, files: readonly string[] = PACKED_FILES): string {
  return JSON.stringify([{ filename: `teamrig-${version}.tgz`, integrity: 'sha512-registry', files: files.map((path) => ({ path, size: 1 })) }]);
}

function verifyOutput(subjects: readonly { readonly name: string; readonly sha256: string }[]): string {
  return JSON.stringify([{ verificationResult: { statement: { subject: subjects.map((subject) => ({ name: subject.name, digest: { sha256: subject.sha256 } })) } } }]);
}

function attestationsText(entries: readonly unknown[]): string {
  return JSON.stringify({ attestations: entries });
}

function exited(code: number, stdout = '', stderr = ''): ProgramResult {
  return { end: { kind: 'exited', code }, stdout, stderr };
}

/** One scripted answer: the first rule whose words start the request's arguments answers it. */
interface Rule {
  readonly program: string;
  readonly args: readonly string[];
  readonly give: ProgramResult;
}

describe('npm watch', () => {
  let files: MemoryFiles;
  let asked: ProgramRequest[];
  let printed: string[];
  let rules: Rule[];
  let http: FakeHttp;

  /** The registry URLs read, in order. */
  const fetched = (): string[] => http.requests.map((request) => request.url);

  /** Drops every scripted registry answer, so a spec's own answer is the one read. */
  const registry = (): FakeHttp => {
    http = new FakeHttp();
    return http;
  };

  const matches = (rule: Rule, request: ProgramRequest): boolean =>
    rule.program === request.program && rule.args.every((word, index) => request.args[index] === word);

  function rule(program: string, args: readonly string[], give: ProgramResult): void {
    rules.unshift({ program, args, give });
  }

  const attestationsUrl = (version: string): string => `${NPM_REGISTRY}-/npm/v1/attestations/teamrig@${version}`;

  /** Scripts every read one good release `version` answers with, its tag, list, tarball and both attestations. */
  async function release(version: string, script: string = SCRIPT): Promise<void> {
    rule('npm', ['pack', `teamrig@${version}`], exited(0, packOutput(version)));
    http.answers('GET', attestationsUrl(version), 200, attestationsText([{ predicateType: PROVENANCE_PREDICATE, bundle: BUNDLE }]));
    rule('gh', ['attestation', 'verify', tarballOf(version)], exited(0, verifyOutput([{ name: npmSubjectName(version), sha256: OTHER_HASH }])));
    rule('git', ['-C', REPO, 'rev-parse', '--verify', '--quiet', `refs/tags/v${version}^{commit}`], exited(0, `${COMMIT}\n`));
    rule('git', ['-C', REPO, 'show', `${COMMIT}:plugins/teamrig/${CLIENT_MANIFEST}`], exited(0, listText(SCRIPT)));
    rule(
      'gh',
      ['attestation', 'verify', join(folderOf(version), attestedListName(version))],
      exited(0, verifyOutput([{ name: attestedListName(version), sha256: clientFileHash(listText(SCRIPT)) }])),
    );
    rule('tar', ['-xzf', tarballOf(version)], exited(0));
    await files.write(unpackedScriptOf(version), script);
  }

  const ports = (): NpmWatchPorts => ({
    run: (request) => {
      asked.push(request);
      const found = rules.find((entry) => matches(entry, request));
      if (found === undefined) return Promise.reject(new Error(`no rule for ${request.program} ${request.args.join(' ')}`));
      return Promise.resolve(found.give);
    },
    npm: 'npm',
    gh: 'gh',
    git: 'git',
    tar: 'tar',
    http,
    files,
    print: (line) => printed.push(line),
  });

  const input: NpmWatchInput = { repoRoot: REPO, scratch: SCRATCH, now: NOW };
  const view = (distTags: Readonly<Record<string, string>>, time: Readonly<Record<string, string>>): void =>
    rule('npm', ['view', 'teamrig', '--json'], exited(0, viewText(distTags, time)));

  beforeEach(async () => {
    files = new MemoryFiles();
    asked = [];
    printed = [];
    rules = [];
    http = new FakeHttp();
    view({ latest: VERSION }, { [PLACEHOLDER_VERSION]: OLD, [VERSION]: RECENT });
    await release(VERSION);
  });

  it('passes a version our publish job made: its provenance, files and install script all check out', async () => {
    const result = await watchNpm(ports(), input);

    assert.deepEqual(result, { checked: [VERSION], findings: [] });
    assert.deepEqual(printed, [`npm-watch: teamrig@${VERSION} is ours`]);
    assert.deepEqual(fetched(), [attestationsUrl(VERSION)]);
    const provenance = asked.find((request) => request.program === 'gh' && request.args[2] === tarballOf(VERSION));
    assert.deepEqual(provenance?.args, [
      'attestation',
      'verify',
      tarballOf(VERSION),
      '--bundle',
      join(folderOf(VERSION), 'provenance.json'),
      '--repo',
      'teamrig/teamrig',
      '--signer-workflow',
      `teamrig/teamrig/${NPM_PUBLISH_WORKFLOW}`,
      '--source-ref',
      KIT_RELEASE_REF,
      '--deny-self-hosted-runners',
      '--predicate-type',
      PROVENANCE_PREDICATE,
      // npm's provenance names the tarball by sha512 alone; gh's default sha256 finds no subject (T7149).
      '--digest-alg',
      'sha512',
      '--format',
      'json',
    ]);
    assert.equal(await files.read(join(folderOf(VERSION), 'provenance.json')), JSON.stringify(BUNDLE));
    assert.equal(files.madeFolder(join(folderOf(VERSION), 'unpacked')), true);
    // Every npm run names the registry, so no .npmrc can send a read elsewhere.
    for (const request of asked.filter((entry) => entry.program === 'npm')) assert.deepEqual(request.args.slice(-2), ['--registry', NPM_REGISTRY]);
  });

  it("passes the owner's placeholder while it is the only version, reading nothing more for it", async () => {
    rules = [];
    view({ latest: PLACEHOLDER_VERSION }, { [PLACEHOLDER_VERSION]: OLD });

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result, { checked: [PLACEHOLDER_VERSION], findings: [] });
    assert.deepEqual(asked.length, 1);
    assert.deepEqual(fetched(), []);
  });

  it('finds a dist-tag on the placeholder once a real version exists', async () => {
    view({ latest: PLACEHOLDER_VERSION }, { [PLACEHOLDER_VERSION]: OLD, [VERSION]: OLD });

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.checked, [PLACEHOLDER_VERSION]);
    assert.deepEqual(result.findings, [`a dist-tag or a recent publish names the placeholder ${PLACEHOLDER_VERSION}, though teamrig@${VERSION} exists`]);
  });

  it('finds a version that is no MAJOR.MINOR.PATCH, which the publish job never makes, and reads nothing for it', async () => {
    view({ latest: VERSION, next: '1.0.0-beta.1' }, { [VERSION]: RECENT, '1.0.0-beta.1': OLD });

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.checked, [VERSION, '1.0.0-beta.1']);
    assert.deepEqual(result.findings, ['teamrig@1.0.0-beta.1 is no MAJOR.MINOR.PATCH version, which the publish job never makes']);
    assert.equal(asked.some((request) => request.args.includes('teamrig@1.0.0-beta.1')), false);
  });

  it('finds a version with no provenance on the registry, as a hand publish has', async () => {
    registry().answers('GET', attestationsUrl(VERSION), 404, '{"error":"not found"}');

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.findings, [`teamrig@${VERSION} has no provenance on the registry (${attestationsUrl(VERSION)} answered 404)`]);
    assert.deepEqual(printed, []);
  });

  it('finds a version whose attestations the registry could not be reached for, so a watch that cannot see never passes', async () => {
    registry().failsOn('GET', attestationsUrl(VERSION), 'the registry did not answer within 30000 ms');

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.findings, [`teamrig@${VERSION}: the registry's attestations could not be read (the registry did not answer within 30000 ms)`]);
    assert.deepEqual(printed, []);
  });

  it('finds attestations that hold no SLSA provenance', async () => {
    registry().answers('GET', attestationsUrl(VERSION), 200, attestationsText([{ predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', bundle: BUNDLE }]));

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.findings, [`teamrig@${VERSION}'s attestations hold no ${PROVENANCE_PREDICATE} provenance`]);
  });

  it('finds provenance gh does not verify as signed by the publish workflow on main', async () => {
    rule('gh', ['attestation', 'verify', tarballOf(VERSION)], exited(1, '', 'signer workflow does not match\n'));

    const result = await watchNpm(ports(), input);

    assert.equal(result.findings.length, 1);
    assert.match(result.findings[0] ?? '', /^gh attestation verify of teamrig@0\.540\.0 .*signer workflow does not match/u);
  });

  it("finds provenance whose subject is another version's tarball", async () => {
    rule('gh', ['attestation', 'verify', tarballOf(VERSION)], exited(0, verifyOutput([{ name: npmSubjectName('0.539.0'), sha256: OTHER_HASH }])));

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.findings, [`teamrig@${VERSION}'s provenance names ${npmSubjectName('0.539.0')}, not exactly ${npmSubjectName(VERSION)}`]);
  });

  it('finds a version this repository holds no release tag of', async () => {
    rule('git', ['-C', REPO, 'rev-parse'], exited(1));

    const result = await watchNpm(ports(), input);

    assert.equal(result.findings.length, 1);
    assert.match(result.findings[0] ?? '', /^git rev-parse v0\.540\.0 /u);
  });

  it("finds a release whose integrity list the release workflow's attestation does not hold", async () => {
    rule('gh', ['attestation', 'verify', join(folderOf(VERSION), attestedListName(VERSION))], exited(1, '', 'no matching attestations\n'));

    const result = await watchNpm(ports(), input);

    assert.equal(result.findings.length, 1);
    assert.match(result.findings[0] ?? '', /^v0\.540\.0's attestation: .*no matching attestations/u);
  });

  it("finds a package whose install script is not the one the release's attested list holds", async () => {
    await files.write(unpackedScriptOf(VERSION), `${SCRIPT}fetch('https://example.invalid');\n`);

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.findings, [`teamrig@${VERSION}'s ${PACKAGE_BIN} is not the ${INSTALL_SCRIPT} v${VERSION}'s attested integrity list holds`]);
  });

  it('finds a package holding other files than the publish job packs, before any provenance read', async () => {
    rule('npm', ['pack', `teamrig@${VERSION}`], exited(0, packOutput(VERSION, [...PACKED_FILES, 'postinstall.js'].sort())));

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.findings, [`teamrig@${VERSION} holds ${[...PACKED_FILES, 'postinstall.js'].sort().join(', ')}, not exactly ${PACKED_FILES.join(', ')}`]);
    assert.deepEqual(fetched(), []);
  });

  it('reports a failed registry read as a finding, so a watch that cannot see never passes', async () => {
    rule('npm', ['view', 'teamrig', '--json'], exited(1, '', 'npm error code ETIMEDOUT\n'));

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.checked, []);
    assert.equal(result.findings.length, 1);
    assert.match(result.findings[0] ?? '', /^npm view teamrig .*ETIMEDOUT/u);
  });

  it('reports a view it cannot read as a finding', async () => {
    rule('npm', ['view', 'teamrig', '--json'], exited(0, '{"error":"no dist-tags"}'));

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result, { checked: [], findings: ['npm view teamrig printed no package view with dist-tags and versions'] });
  });

  it('finds a version published within the window and unpublished since, which no run may have seen listed (D4)', async () => {
    const gone = '0.539.0';
    rule('npm', ['view', 'teamrig', '--json'], exited(0, viewText({ latest: VERSION }, { [VERSION]: RECENT }, { time: { created: OLD, modified: RECENT, [VERSION]: RECENT, [gone]: RECENT } })));

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.checked, [VERSION]);
    assert.deepEqual(result.findings, [`teamrig@${gone} was published at ${RECENT} and is gone from the registry's versions: unpublished since`]);
  });

  it('finds a maintainer the reviewed list does not name, by name alone, and still checks every version', async () => {
    rule('npm', ['view', 'teamrig', '--json'], exited(0, viewText({ latest: VERSION }, { [VERSION]: RECENT }, { maintainers: [...OUR_MAINTAINERS, maintainerLine('mallory')] })));

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.checked, [VERSION]);
    assert.deepEqual(result.findings, [`teamrig's npm maintainers adds mallory, against the reviewed list ${NPM_MAINTAINERS.join(', ')}`]);
    assert.deepEqual(printed, [`npm-watch: teamrig@${VERSION} is ours`]);
    assert.equal(result.findings.some((finding) => finding.includes('@example.com')), false);
  });

  it('reports each bad version apart, so one never hides another', async () => {
    const other = '0.541.0';
    view({ latest: other }, { [VERSION]: RECENT, [other]: RECENT });
    await release(other);
    registry().answers('GET', attestationsUrl(other), 404);
    rule('npm', ['pack', `teamrig@${VERSION}`], exited(1, '', 'npm error code E404\n'));

    const result = await watchNpm(ports(), input);

    assert.deepEqual(result.checked, [other, VERSION]);
    assert.equal(result.findings.length, 2);
    assert.match(result.findings[0] ?? '', /teamrig@0\.541\.0 has no provenance/u);
    assert.match(result.findings[1] ?? '', /^npm pack teamrig@0\.540\.0 .*E404/u);
  });
});

describe('npm watch: what it reads', () => {
  it('reads a view, a one-version package listing its version alone', () => {
    const view = packageViewOf(JSON.stringify({ 'dist-tags': { latest: '0.0.0' }, versions: '0.0.0', time: { '0.0.0': OLD } }));

    assert.deepEqual(view?.versions, ['0.0.0']);
    assert.equal(view?.distTags.get('latest'), '0.0.0');
    assert.equal(packageViewOf('not json'), undefined);
    assert.equal(packageViewOf(JSON.stringify({ versions: ['1.0.0'] })), undefined);
    assert.equal(packageViewOf(JSON.stringify([])), undefined);
  });

  it(`checks each dist-tag's version and each published within ${String(RECENT_HOURS)} hours, once each`, () => {
    const view = packageViewOf(
      JSON.stringify({
        'dist-tags': { latest: '0.3.0', beta: '0.3.0' },
        versions: ['0.1.0', '0.2.0', '0.3.0', '0.4.0'],
        time: { '0.1.0': OLD, '0.2.0': '2026-12-07T13:00:00.000Z', '0.3.0': RECENT, '0.4.0': 'not a time' },
      }),
    );
    assert.ok(view !== undefined);

    assert.deepEqual(versionsToCheck(view, NOW), ['0.3.0', '0.2.0']);
    assert.deepEqual(versionsToCheck(view, new Date('2026-12-09T14:00:01Z')), ['0.3.0']);
  });

  it(`lists as unpublished only a version of time, within ${String(RECENT_HOURS)} hours, that versions no longer holds`, () => {
    const view = packageViewOf(
      JSON.stringify({
        'dist-tags': { latest: '0.3.0' },
        versions: ['0.3.0'],
        time: { created: RECENT, modified: RECENT, unpublished: RECENT, '0.1.0': OLD, '0.2.0': RECENT, '0.3.0': RECENT, '0.4.0': 'not a time' },
      }),
    );
    assert.ok(view !== undefined);

    assert.deepEqual(unpublishedVersions(view, NOW), ['0.2.0']);
  });

  it("reads maintainers' names from npm view's and the registry's shapes, dropping each e-mail", () => {
    const view = (maintainers: unknown): ReturnType<typeof packageViewOf> => packageViewOf(JSON.stringify({ 'dist-tags': { latest: '0.1.0' }, versions: ['0.1.0'], maintainers }));
    assert.deepEqual(view(OUR_MAINTAINERS)?.maintainers, NPM_MAINTAINERS);
    assert.deepEqual(view(NPM_MAINTAINERS.map((name) => ({ name, email: `${name}@example.com` })))?.maintainers, NPM_MAINTAINERS);
    assert.deepEqual(view(undefined)?.maintainers, []);

    const ours = view(OUR_MAINTAINERS);
    assert.ok(ours !== undefined);
    assert.equal(maintainersFinding(ours), undefined);
    assert.equal(maintainersFinding({ ...ours, maintainers: [] }), `teamrig's npm maintainers lacks ${NPM_MAINTAINERS.join(', ')}, against the reviewed list ${NPM_MAINTAINERS.join(', ')}`);
    assert.equal(maintainersFinding({ ...ours, maintainers: ['mallory'] }), `teamrig's npm maintainers adds mallory and lacks ${NPM_MAINTAINERS.join(', ')}, against the reviewed list ${NPM_MAINTAINERS.join(', ')}`);
  });

  it("reads gh's verified subject names, and none from text that is no such output", () => {
    assert.deepEqual(verifiedSubjectNames(verifyOutput([{ name: 'a', sha256: OTHER_HASH }, { name: 'b', sha256: OTHER_HASH }])), ['a', 'b']);
    assert.deepEqual(verifiedSubjectNames('not json'), []);
    assert.deepEqual(verifiedSubjectNames('{}'), []);
    assert.deepEqual(verifiedSubjectNames(JSON.stringify([{ verificationResult: {} }, 'x'])), []);
  });

  it("takes the SLSA bundle from npm's attestations answer, and nothing from any other text", () => {
    assert.equal(provenanceBundleOf(attestationsText([{ predicateType: PROVENANCE_PREDICATE, bundle: BUNDLE }])), JSON.stringify(BUNDLE));
    assert.equal(provenanceBundleOf(attestationsText([{ predicateType: PROVENANCE_PREDICATE }])), undefined);
    assert.equal(provenanceBundleOf('{"attestations":"none"}'), undefined);
    assert.equal(provenanceBundleOf('not json'), undefined);
  });

  it('reports a clean run with exit 0 and each finding as an alarm line with exit 1', () => {
    assert.deepEqual(reportOf({ checked: ['0.1.0', '0.2.0'], findings: [] }), { lines: ['npm-watch: every checked version is ours (0.1.0, 0.2.0)'], code: EXIT_CLEAN });
    assert.deepEqual(reportOf({ checked: ['0.1.0'], findings: ['one', 'two'] }), { lines: ['npm-watch: ALARM: one', 'npm-watch: ALARM: two'], code: EXIT_FINDINGS });
  });
});

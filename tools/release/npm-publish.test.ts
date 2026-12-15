import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import type { ProgramRequest, ProgramResult } from '../../src/core/program-runner.ts';
import { CLIENT_MANIFEST, clientFileHash } from '../../src/exec/client-integrity.ts';
import { attestedListName } from '../../src/kit/kit-attestation.ts';
import { MemoryFiles } from '../../src/testing/memory-files.ts';
import { EXIT_CLEAN, EXIT_FINDINGS } from '../lib/exit.ts';
import {
  compareVersions,
  INSTALL_SCRIPT,
  isInside,
  NODE_LINE,
  NPM_REGISTRY,
  PACKAGE_BIN,
  PACKED_FILES,
  packageJsonText,
  packageProblem,
  packedTarballOf,
  publishToNpm,
  README_TEMPLATE,
  reportOf,
  versionParts,
  VIEW_WAITS_MS,
  type NpmPublishInput,
  type NpmPublishPorts,
} from './npm-publish.ts';

const MAIN = join('/work', 'main');
const STABLE = join('/work', 'stable');
const SCRATCH = join('/runner', 'tmp', 'teamrig-npm-1');
const PLUGIN = join(STABLE, 'plugins', 'teamrig');
const COMMIT = 'c'.repeat(40);
const VERSION = '0.535.0';
const SCRIPT = `${NODE_LINE}\nconsole.log('install');\n`;
const TARBALL = `teamrig-${VERSION}.tgz`;
const INTEGRITY = 'sha512-packed';
const OTHER_HASH = 'a'.repeat(64);

function listText(script: string): string {
  return `${JSON.stringify({ files: { [INSTALL_SCRIPT]: clientFileHash(script), 'dist/cli/main.js': OTHER_HASH } }, null, 2)}\n`;
}

function packOutput(files: readonly string[] = PACKED_FILES, integrity: string = INTEGRITY): string {
  return JSON.stringify([{ filename: TARBALL, integrity, files: files.map((path) => ({ path, size: 1 })) }]);
}

function exited(code: number, stdout = '', stderr = ''): ProgramResult {
  return { end: { kind: 'exited', code }, stdout, stderr };
}

/** One scripted answer: the first rule whose words start the request's arguments answers it. */
interface Rule {
  readonly program: string;
  readonly args: readonly string[];
  readonly give: ProgramResult | (() => ProgramResult);
}

describe('npm publish', () => {
  let files: MemoryFiles;
  let asked: ProgramRequest[];
  let waits: number[];
  let printed: string[];
  let rules: Rule[];

  const matches = (rule: Rule, request: ProgramRequest): boolean =>
    rule.program === request.program && rule.args.every((word, index) => request.args[index] === word);

  function rule(program: string, args: readonly string[], give: Rule['give']): void {
    rules.unshift({ program, args, give });
  }

  const ports = (): NpmPublishPorts => ({
    run: (request) => {
      asked.push(request);
      const found = rules.find((entry) => matches(entry, request));
      if (found === undefined) return Promise.reject(new Error(`no rule for ${request.program} ${request.args.join(' ')}`));
      return Promise.resolve(typeof found.give === 'function' ? found.give() : found.give);
    },
    npm: 'npm',
    gh: 'gh',
    git: 'git',
    files,
    wait: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    print: (line) => printed.push(line),
  });

  const input = (changes: Partial<NpmPublishInput> = {}): NpmPublishInput => ({ mainRoot: MAIN, stableRoot: STABLE, scratch: SCRATCH, dryRun: false, ...changes });
  const ran = (program: string, first: string): readonly ProgramRequest[] => asked.filter((request) => request.program === program && request.args[0] === first);

  beforeEach(async () => {
    files = new MemoryFiles();
    asked = [];
    waits = [];
    printed = [];
    rules = [];
    await files.write(join(PLUGIN, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'teamrig', version: VERSION }));
    await files.write(join(PLUGIN, CLIENT_MANIFEST), listText(SCRIPT));
    await files.write(join(PLUGIN, INSTALL_SCRIPT), SCRIPT);
    await files.write(join(MAIN, README_TEMPLATE), '# teamrig\n');
    await files.write(join(MAIN, 'plugins', 'teamrig', 'LICENSE'), 'Apache License\n');
    await files.write(join(MAIN, 'plugins', 'teamrig', 'NOTICE'), 'teamrig\n');
    rule('npm', ['--version'], exited(0, '11.19.1\n'));
    rule('npm', ['view', 'teamrig', 'version'], exited(0, '0.534.0\n'));
    rule('git', ['-C', STABLE, 'rev-parse', 'HEAD'], exited(0, `${COMMIT}\n`));
    rule('gh', ['attestation', 'verify'], () =>
      exited(0, JSON.stringify([{ verificationResult: { statement: { subject: [{ name: attestedListName(VERSION), digest: { sha256: clientFileHash(listText(SCRIPT)) } }] } } }])),
    );
    rule('npm', ['pack'], exited(0, packOutput()));
    rule('npm', ['publish'], exited(0));
    rule('npm', ['view', `teamrig@${VERSION}`, 'dist.integrity'], exited(0, `${INTEGRITY}\n`));
  });

  it("publishes stable's attested install script, packed from the scratch folder, with provenance, against the registry", async () => {
    const result = await publishToNpm(ports(), input());

    assert.deepEqual(result, { kind: 'published', version: VERSION, integrity: INTEGRITY });
    assert.deepEqual(
      asked.map((request) => `${request.program} ${request.args.slice(0, 2).join(' ')}`),
      ['npm --version', 'npm view teamrig', `git -C ${STABLE}`, 'gh attestation verify', `npm pack ${join(SCRATCH, 'package')}`, `npm publish ${join(SCRATCH, TARBALL)}`, `npm view teamrig@${VERSION}`],
    );
    const [publish] = ran('npm', 'publish');
    assert.deepEqual(publish?.args, ['publish', join(SCRATCH, TARBALL), '--access', 'public', '--provenance', '--ignore-scripts', '--registry', NPM_REGISTRY]);
    for (const request of asked.filter((entry) => entry.program === 'npm' && entry.args[0] !== '--version')) {
      assert.deepEqual(request.args.slice(-2), ['--registry', NPM_REGISTRY], request.args.join(' '));
    }
    const [packed] = ran('npm', 'pack');
    assert.deepEqual(packed?.args, ['pack', join(SCRATCH, 'package'), '--pack-destination', SCRATCH, '--json', '--ignore-scripts', '--registry', NPM_REGISTRY]);
    assert.equal(await files.read(join(SCRATCH, 'package', PACKAGE_BIN)), SCRIPT);
    assert.equal(await files.read(join(SCRATCH, 'package', 'package.json')), packageJsonText(VERSION));
    assert.equal(await files.read(join(SCRATCH, 'package', 'NOTICE')), 'teamrig\n');
    assert.match(printed.join('\n'), new RegExp(`v${VERSION} \\(${COMMIT}\\): its integrity list is attested`));
  });

  it('checks the attestation of the list it copies into the scratch folder, against the release workflow on main', async () => {
    await publishToNpm(ports(), input());

    const [verify] = ran('gh', 'attestation');
    assert.equal(verify?.args[2], join(SCRATCH, 'attest', attestedListName(VERSION)));
    assert.ok(verify?.args.includes('--source-ref'));
    assert.ok(verify?.args.includes('teamrig/teamrig/.github/workflows/release.yml'));
  });

  it('packs the script with LF line ends, as the build wrote it and the list hashes it', async () => {
    const crlf = SCRIPT.replace(/\n/gu, '\r\n');
    await files.write(join(PLUGIN, INSTALL_SCRIPT), crlf);

    assert.equal((await publishToNpm(ports(), input())).kind, 'published');
    assert.equal(await files.read(join(SCRATCH, 'package', PACKAGE_BIN)), SCRIPT);
  });

  it('publishes nothing when the registry holds the version already, and checks nothing past that', async () => {
    rule('npm', ['view', 'teamrig', 'version'], exited(0, `${VERSION}\n`));

    assert.deepEqual(await publishToNpm(ports(), input()), { kind: 'current', version: VERSION });
    assert.deepEqual(ran('gh', 'attestation'), []);
    assert.deepEqual(ran('npm', 'pack'), []);
  });

  it("refuses a registry version newer than stable's, compared as versions, not as text", async () => {
    rule('npm', ['view', 'teamrig', 'version'], exited(0, '0.600.0\n'));
    const newer = await publishToNpm(ports(), input());
    assert.equal(newer.kind, 'refused');
    assert.match(newer.kind === 'refused' ? newer.why : '', /latest teamrig is 0\.600\.0, newer than stable's 0\.535\.0/);
    assert.deepEqual(ran('npm', 'publish'), []);

    // As text 0.99.0 sorts after 0.535.0; as a version it is older, so stable's publishes.
    rule('npm', ['view', 'teamrig', 'version'], exited(0, '0.99.0\n'));
    assert.equal((await publishToNpm(ports(), input())).kind, 'published');
  });

  it('publishes the first version when the registry has no such package, and refuses any other failed read', async () => {
    rule('npm', ['view', 'teamrig', 'version'], exited(1, '', 'npm error code E404\nnpm error 404 Not Found'));
    assert.equal((await publishToNpm(ports(), input())).kind, 'published');

    rule('npm', ['view', 'teamrig', 'version'], exited(1, '', 'npm error code ETIMEDOUT'));
    const failed = await publishToNpm(ports(), input());
    assert.match(failed.kind === 'refused' ? failed.why : '', /npm view teamrig version failed \(exit 1\): npm error code ETIMEDOUT/);
  });

  it('refuses a registry latest that is no release version', async () => {
    rule('npm', ['view', 'teamrig', 'version'], exited(0, '1.0.0-beta.1\n'));
    const result = await publishToNpm(ports(), input());
    assert.match(result.kind === 'refused' ? result.why : '', /latest teamrig is 1\.0\.0-beta\.1, no MAJOR\.MINOR\.PATCH/);
  });

  it('refuses an npm older than trusted publishing needs, compared as versions', async () => {
    rule('npm', ['--version'], exited(0, '11.5.0\n'));
    const old = await publishToNpm(ports(), input());
    assert.match(old.kind === 'refused' ? old.why : '', /npm 11\.5\.0 cannot publish through trusted publishing; it needs 11\.5\.1 or newer/);
    assert.equal(ran('npm', 'view').length, 0);

    rule('npm', ['--version'], exited(0, '11.10.0\n'));
    assert.equal((await publishToNpm(ports(), input())).kind, 'published');
  });

  it("refuses a scratch folder inside either checkout, where the checkout's .npmrc is in reach", async () => {
    for (const scratch of [join(MAIN, 'tmp'), STABLE]) {
      const result = await publishToNpm(ports(), input({ scratch }));
      assert.match(result.kind === 'refused' ? result.why : '', /lies inside the checkout/);
    }
    assert.deepEqual(asked, []);
  });

  it('refuses a stable plugin.json with no release version', async () => {
    for (const text of ['{', JSON.stringify({ name: 'teamrig' }), JSON.stringify({ version: '0.535.0-rc.1' })]) {
      await files.write(join(PLUGIN, '.claude-plugin', 'plugin.json'), text);
      const result = await publishToNpm(ports(), input());
      assert.equal(result.kind, 'refused', text);
    }
  });

  it('refuses when the attestation does not verify, and packs nothing', async () => {
    rule('gh', ['attestation', 'verify'], exited(1, '', 'no matching attestations found'));

    const result = await publishToNpm(ports(), input());
    assert.match(result.kind === 'refused' ? result.why : '', /v0\.535\.0's attestation: gh attestation verify failed \(exit 1\): no matching attestations found/);
    assert.deepEqual(ran('npm', 'pack'), []);
  });

  it('refuses a script the attested list does not hold, or holds with another sha256', async () => {
    await files.write(join(PLUGIN, INSTALL_SCRIPT), `${SCRIPT}// edited\n`);
    const edited = await publishToNpm(ports(), input());
    assert.match(edited.kind === 'refused' ? edited.why : '', /is not the file v0\.535\.0's integrity list holds/);

    const without = `${JSON.stringify({ files: { 'dist/cli/main.js': OTHER_HASH } }, null, 2)}\n`;
    await files.write(join(PLUGIN, CLIENT_MANIFEST), without);
    rule('gh', ['attestation', 'verify'], () =>
      exited(0, JSON.stringify([{ verificationResult: { statement: { subject: [{ name: attestedListName(VERSION), digest: { sha256: clientFileHash(without) } }] } } }])),
    );
    const unlisted = await publishToNpm(ports(), input());
    assert.match(unlisted.kind === 'refused' ? unlisted.why : '', /integrity list holds no dist\/install\/install-teamrig\.js/);
    assert.deepEqual(ran('npm', 'pack'), []);

    const empty = '{"files":{}}\n';
    await files.write(join(PLUGIN, CLIENT_MANIFEST), empty);
    rule('gh', ['attestation', 'verify'], () =>
      exited(0, JSON.stringify([{ verificationResult: { statement: { subject: [{ name: attestedListName(VERSION), digest: { sha256: clientFileHash(empty) } }] } } }])),
    );
    const notList = await publishToNpm(ports(), input());
    assert.match(notList.kind === 'refused' ? notList.why : '', /integrity list is no list of file hashes/);
  });

  it('refuses an attested script with no node line, which no shell could start', async () => {
    const bare = "console.log('install');\n";
    await files.write(join(PLUGIN, INSTALL_SCRIPT), bare);
    await files.write(join(PLUGIN, CLIENT_MANIFEST), listText(bare));
    rule('gh', ['attestation', 'verify'], () =>
      exited(0, JSON.stringify([{ verificationResult: { statement: { subject: [{ name: attestedListName(VERSION), digest: { sha256: clientFileHash(listText(bare)) } }] } } }])),
    );

    const result = await publishToNpm(ports(), input());
    assert.match(result.kind === 'refused' ? result.why : '', /does not start with #!\/usr\/bin\/env node/);
  });

  it('refuses a pack holding any other file list, or no JSON, and publishes nothing', async () => {
    for (const said of [packOutput([...PACKED_FILES, 'binding.gyp'].sort()), packOutput(PACKED_FILES.slice(1)), 'npm notice', '[]']) {
      rule('npm', ['pack'], exited(0, said));
      const result = await publishToNpm(ports(), input());
      assert.equal(result.kind, 'refused', said);
    }
    assert.deepEqual(ran('npm', 'publish'), []);
  });

  it('packs and publishes nothing on a dry run', async () => {
    assert.deepEqual(await publishToNpm(ports(), input({ dryRun: true })), { kind: 'packed', version: VERSION, integrity: INTEGRITY });
    assert.deepEqual(ran('npm', 'publish'), []);
  });

  it('refuses a failed publish, and reads nothing after it', async () => {
    rule('npm', ['publish'], exited(1, '', 'npm error code E403'));

    const result = await publishToNpm(ports(), input());
    assert.match(result.kind === 'refused' ? result.why : '', /npm publish failed \(exit 1\): npm error code E403/);
    assert.equal(ran('npm', 'view').length, 1);
  });

  it('reads the registry again until the version shows, then holds it to the packed integrity', async () => {
    let reads = 0;
    rule('npm', ['view', `teamrig@${VERSION}`, 'dist.integrity'], () => {
      reads += 1;
      return reads < 3 ? exited(0, '') : exited(0, `${INTEGRITY}\n`);
    });
    assert.equal((await publishToNpm(ports(), input())).kind, 'published');
    assert.deepEqual(waits, [10_000, 20_000]);

    rule('npm', ['view', `teamrig@${VERSION}`, 'dist.integrity'], exited(0, 'sha512-other\n'));
    const other = await publishToNpm(ports(), input());
    assert.equal(other.kind, 'unconfirmed');
    assert.match(other.kind === 'unconfirmed' ? other.why : '', /has integrity sha512-other, not the packed sha512-packed/);

    rule('npm', ['view', `teamrig@${VERSION}`, 'dist.integrity'], exited(1, '', 'E404'));
    waits = [];
    const never = await publishToNpm(ports(), input());
    assert.deepEqual(never, {
      kind: 'unconfirmed',
      version: VERSION,
      integrity: INTEGRITY,
      why: 'the registry shows no teamrig@0.535.0 after 9 reads over 6 minutes',
    });
    assert.deepEqual(waits, VIEW_WAITS_MS);
  });

  it('confirms a version the registry shows only 2.6 minutes after the publish, as 0.561.0 and 0.567.0 did (T7152)', async () => {
    let waited = 0;
    rule('npm', ['view', `teamrig@${VERSION}`, 'dist.integrity'], () => (waited >= 156_000 ? exited(0, `${INTEGRITY}\n`) : exited(1, '', 'E404')));
    const timed = (): NpmPublishPorts => ({
      ...ports(),
      wait: (ms) => {
        waited += ms;
        return Promise.resolve();
      },
    });

    assert.deepEqual(await publishToNpm(timed(), input()), { kind: 'published', version: VERSION, integrity: INTEGRITY });
    assert.ok(waited < 360_000, `confirmed after ${String(waited)} ms of waits`);
  });

  it('waits 6 minutes at most, so the npm job ends inside its 10-minute limit', () => {
    assert.equal(VIEW_WAITS_MS.reduce((sum, ms) => sum + ms, 0), 360_000);
  });

  it('lets an unexpected failure through, never as a refusal', async () => {
    rule('npm', ['pack'], () => {
      throw new Error('disk full');
    });
    await assert.rejects(publishToNpm(ports(), input()), /disk full/);
  });
});

describe('npm package parts', () => {
  it('writes a package.json with a bin, the repository provenance names, and nothing that runs at install', () => {
    const text = packageJsonText('1.2.3');
    assert.equal(packageProblem(text, '1.2.3'), undefined);
    assert.match(text, /"teamrig": "install-teamrig\.js"/);
    assert.match(text, /"url": "git\+https:\/\/github\.com\/teamrig\/teamrig\.git"/);
    assert.match(text, /"type": "module"/);
  });

  it('finds each key that would run code at install or pull in a package, and a wrong name or version', () => {
    const base = { name: 'teamrig', version: '1.2.3' };
    assert.match(packageProblem(JSON.stringify({ ...base, scripts: {}, gypfile: true }), '1.2.3') ?? '', /holds scripts, gypfile/);
    assert.match(packageProblem(JSON.stringify({ ...base, bundledDependencies: [] }), '1.2.3') ?? '', /holds bundledDependencies/);
    assert.match(packageProblem(JSON.stringify({ ...base, name: 'other' }), '1.2.3') ?? '', /names no package teamrig/);
    assert.match(packageProblem(JSON.stringify(base), '1.2.4') ?? '', /names no version 1\.2\.4/);
    assert.equal(packageProblem('{', '1.2.3'), 'package.json does not parse');
    assert.equal(packageProblem('[]', '1.2.3'), 'package.json is no object');
  });

  it("reads one tarball from npm pack's JSON, its files sorted, and nothing from any other shape", () => {
    assert.deepEqual(packedTarballOf(JSON.stringify([{ filename: 'a.tgz', integrity: 'sha512-x', files: [{ path: 'b' }, { path: 'a' }] }])), {
      filename: 'a.tgz',
      integrity: 'sha512-x',
      files: ['a', 'b'],
    });
    for (const text of ['{', '{}', '[]', '[1]', '[{},{}]', '[{"filename":"a.tgz","integrity":"x"}]', '[{"filename":"a.tgz","integrity":"x","files":[1]}]']) {
      assert.equal(packedTarballOf(text), undefined, text);
    }
  });

  it('compares release versions by their numbers, and takes no other text', () => {
    const [a, b] = [versionParts('0.99.0'), versionParts('0.535.0')];
    assert.ok(a !== undefined && b !== undefined && compareVersions(a, b) < 0);
    assert.equal(versionParts(' 1.2.3\n')?.join('.'), '1.2.3');
    for (const text of ['v1.2.3', '1.2', '1.2.3-rc.1', '']) assert.equal(versionParts(text), undefined, text);
  });

  it('tells a path inside a folder from one beside it', () => {
    assert.ok(isInside(join('/a', 'b', 'c'), join('/a', 'b')));
    assert.ok(isInside(join('/a', 'b'), join('/a', 'b')));
    assert.ok(!isInside(join('/a', 'bc'), join('/a', 'b')));
    assert.ok(!isInside(join('/x'), join('/a', 'b')));
  });

  it('ends 0 on a publish, a dry run or a current registry, and 1 on a refusal', () => {
    assert.equal(reportOf({ kind: 'published', version: '1.0.0', integrity: 'i' }).code, EXIT_CLEAN);
    assert.equal(reportOf({ kind: 'packed', version: '1.0.0', integrity: 'i' }).code, EXIT_CLEAN);
    assert.equal(reportOf({ kind: 'current', version: '1.0.0' }).code, EXIT_CLEAN);
    const refused = reportOf({ kind: 'refused', why: 'no' });
    assert.deepEqual(refused, { line: 'npm-publish: REFUSED, nothing published: no', code: EXIT_FINDINGS });
  });

  it('ends 1 on an unconfirmed publish and never says nothing was published, since npm accepted it (T7152)', () => {
    const report = reportOf({ kind: 'unconfirmed', version: '1.0.0', integrity: 'i', why: 'the registry shows no teamrig@1.0.0' });
    assert.equal(report.code, EXIT_FINDINGS);
    assert.match(report.line, /^npm-publish: UNCONFIRMED: npm accepted teamrig@1\.0\.0 \(packed i\), but the registry shows no teamrig@1\.0\.0/);
    assert.doesNotMatch(report.line, /nothing published/);
  });
});

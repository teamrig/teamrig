import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BrowserRun, buildKit, runBrowser } from './social-kit-build.ts';
import { BRAND_DIR, kitFiles, SHOTS, SOCIAL_DIR, THEMES } from './social-kit.ts';
import { fakeJpeg, fakePng, kitSvg } from './social-kit-fixtures.ts';

const avatar = SHOTS.find(({ name }) => name === 'avatar-400') ?? assert.fail('no avatar-400');
const files = kitFiles([avatar], THEMES.slice(0, 1));

/** A browser that answers each file with an image of the given size, and records what it was asked. */
function fakeBrowser(width: number, height: number, seen: { args: readonly string[]; page: string }[]): BrowserRun {
  return (_browser, args) => {
    const url = args.at(-1) ?? assert.fail('no page argument');
    seen.push({ args, page: readFileSync(fileURLToPath(url), 'utf8') });
    const out = Object.fromEntries(files.map(({ file, format }) => [
      file,
      format === 'png' ? `data:image/png;base64,${fakePng(width, height).toString('base64')}` : `data:image/jpeg;base64,${fakeJpeg(width, height).toString('base64')}`,
    ]));
    return `<html><body><pre id="kit">${JSON.stringify(out)}</pre></body></html>`;
  };
}

describe('runBrowser', () => {
  // Node stands in for the browser: a real process, its output and its exit code, with no browser installed.
  it('gives back what the process printed', () => {
    assert.equal(runBrowser(process.execPath, ['-e', 'process.stdout.write("<pre id=kit></pre>")']), '<pre id=kit></pre>');
  });

  it('says the process exited with an error, with what it printed to stderr', () => {
    assert.throws(() => runBrowser(process.execPath, ['-e', 'process.stderr.write("bad flag\\n"); process.exit(3)']), /exited 3: bad flag$/u);
  });

  it('says a browser that cannot start did not run', () => {
    assert.throws(() => runBrowser(join(tmpdir(), 'no-such-browser-here'), []), /did not run: /u);
  });
});

describe('buildKit', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'social-kit-spec-'));
    mkdirSync(join(root, BRAND_DIR), { recursive: true });
    writeFileSync(join(root, BRAND_DIR, 'logo.svg'), kitSvg(480, 128));
    writeFileSync(join(root, BRAND_DIR, 'icon.svg'), kitSvg(64, 64));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('has the browser draw the page from the brand SVGs, writes each file and removes its throwaway folder', () => {
    const seen: { args: readonly string[]; page: string }[] = [];
    const written = buildKit(root, '/x/chrome', fakeBrowser(400, 400, seen), files);
    assert.deepEqual(written, [`${SOCIAL_DIR}/teamrig-avatar-400-light.png`, `${SOCIAL_DIR}/teamrig-avatar-400-light.jpg`]);
    assert.deepEqual(readdirSync(join(root, SOCIAL_DIR)).sort(), ['teamrig-avatar-400-light.jpg', 'teamrig-avatar-400-light.png']);
    assert.deepEqual(readFileSync(join(root, SOCIAL_DIR, 'teamrig-avatar-400-light.png')), fakePng(400, 400));
    const [call] = seen;
    assert.equal(seen.length, 1);
    assert.match(call?.page ?? '', /"file":"teamrig-avatar-400-light\.png"/u);
    const profile = call?.args.find((arg) => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length) ?? assert.fail('no profile');
    assert.equal(existsSync(join(profile, '..')), false);
  });

  it('refuses an image of the wrong size and writes nothing', () => {
    assert.throws(() => buildKit(root, '/x/chrome', fakeBrowser(400, 399, []), files), /came out 400 x 399, not 400 x 400/u);
    assert.equal(existsSync(join(root, SOCIAL_DIR)), false);
  });

  it('removes its throwaway folder when the browser fails', () => {
    let profile = '';
    const failing: BrowserRun = (_browser, args) => {
      profile = args.find((arg) => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length) ?? '';
      throw new Error('chrome exited 1');
    };
    assert.throws(() => buildKit(root, '/x/chrome', failing, files), /chrome exited 1/u);
    assert.notEqual(profile, '');
    assert.equal(existsSync(join(profile, '..')), false);
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  browserArgs, browserCandidates, findBrowser, imageSize, kitFiles, kitOptions, kitPage, kitTable, readKitPage, SHOTS, svgSize, THEMES, themedSvg,
} from './social-kit.ts';
import { fakeJpeg, fakePng, kitSvg } from './social-kit-fixtures.ts';

describe('kitOptions', () => {
  it('takes no option or --browser with its path, anywhere', () => {
    assert.deepEqual(kitOptions([]), { browser: undefined });
    assert.deepEqual(kitOptions(['--browser', '/x/chrome']), { browser: '/x/chrome' });
  });

  it('refuses --browser with no path and any other option', () => {
    assert.throws(() => kitOptions(['--browser']), /--browser needs a path/u);
    assert.throws(() => kitOptions(['--browser', '--x']), /--browser needs a path/u);
    assert.throws(() => kitOptions(['--size', '9']), /unknown option --size 9 \(usage:/u);
    assert.throws(() => kitOptions(['--browser', '/x/chrome', '--size']), /unknown option --size \(usage:/u);
  });
});

describe('kitFiles', () => {
  it('draws every shot in both themes, as PNG and JPEG when solid and PNG alone when transparent', () => {
    const files = kitFiles();
    const solid = SHOTS.filter((shot) => shot.solid).length;
    assert.equal(files.length, solid * THEMES.length * 2 + (SHOTS.length - solid) * THEMES.length);
    assert.equal(files.length, 34);
    assert.equal(new Set(files.map(({ file }) => file)).size, files.length);
    assert.ok(files.every(({ shot, format }) => shot.solid || format === 'png'));
    assert.deepEqual(files.slice(0, 2).map(({ file }) => file), ['teamrig-avatar-400-light.png', 'teamrig-avatar-400-light.jpg']);
  });

  it('keeps each drawn mark inside its picture', () => {
    for (const shot of SHOTS) assert.ok(shot.art <= shot.width, shot.name);
  });
});

describe('themedSvg', () => {
  it('fixes the theme colors, drops the color-scheme switch and scales the root to the art width', () => {
    const svg = themedSvg(kitSvg(480, 128), THEMES[1] ?? assert.fail('no dark theme'), 960);
    assert.doesNotMatch(svg, /@media/u);
    assert.match(svg, /<style>\.g\{fill:#8b949e\}\.p\{fill:#a371f7\}\.ps\{fill:none;stroke:#a371f7\}<\/style>/u);
    assert.deepEqual(svgSize(svg), { width: 960, height: 256 });
  });

  it('refuses an SVG with no style sheet or no size', () => {
    const light = THEMES[0] ?? assert.fail('no light theme');
    assert.throws(() => themedSvg('<svg width="1" height="1"></svg>', light, 10), /no <style>/u);
    assert.throws(() => svgSize('<svg><style></style></svg>'), /no width and height/u);
  });
});

describe('kitPage', () => {
  const sources = new Map([['logo.svg', kitSvg(480, 128, '<title>a</title>')], ['icon.svg', kitSvg(64, 64)]]);

  it('escapes every < of the data so no SVG text can close its script element', () => {
    const page = kitPage(kitFiles(), sources);
    const data = page.slice(page.indexOf('const jobs = '), page.indexOf('const out'));
    assert.doesNotMatch(data, /</u);
    assert.match(data, /\\u003c\/title>/u);
    assert.equal(page.match(/<\/script>/gu)?.length, 1);
  });

  it('centres each mark and gives a transparent shot no background', () => {
    const shot = SHOTS.find(({ name }) => name === 'icon-transparent-512') ?? assert.fail('no icon-transparent-512');
    const page = kitPage(kitFiles([shot], THEMES.slice(0, 1)), sources);
    assert.match(page, /"background":null,"type":"image\/png"/u);
    assert.match(page, /"x":0,"y":0,"w":512,"h":512/u);
  });

  it('refuses a shot whose source SVG was not given', () => {
    assert.throws(() => kitPage(kitFiles(), new Map([['logo.svg', kitSvg(480, 128)]])), /no SVG given for icon\.svg/u);
  });
});

describe('readKitPage', () => {
  const files = kitFiles(SHOTS.slice(0, 1), THEMES.slice(0, 1));
  const dump = (text: string): string => `<html><body><pre id="kit">${text}</pre></body></html>`;
  const png = `data:image/png;base64,${fakePng(400, 400).toString('base64')}`;
  const jpg = `data:image/jpeg;base64,${fakeJpeg(400, 400).toString('base64')}`;

  it('gives each file its bytes', () => {
    const images = readKitPage(dump(JSON.stringify({ 'teamrig-avatar-400-light.png': png, 'teamrig-avatar-400-light.jpg': jpg })), files);
    assert.deepEqual([...images.keys()], ['teamrig-avatar-400-light.png', 'teamrig-avatar-400-light.jpg']);
    assert.deepEqual(imageSize(images.get('teamrig-avatar-400-light.jpg') ?? assert.fail('no jpg')), { width: 400, height: 400 });
  });

  it('refuses an empty, failed, non-object, partial or wrongly typed result', () => {
    assert.throws(() => readKitPage('<html></html>', files), /printed no result/u);
    assert.throws(() => readKitPage(dump(''), files), /printed no result/u);
    assert.throws(() => readKitPage(dump('ERROR boom'), files), /the page failed: boom/u);
    assert.throws(() => readKitPage(dump('null'), files), /no object/u);
    assert.throws(() => readKitPage(dump(JSON.stringify({ 'teamrig-avatar-400-light.png': png })), files), /no image for teamrig-avatar-400-light\.jpg/u);
    assert.throws(
      () => readKitPage(dump(JSON.stringify({ 'teamrig-avatar-400-light.png': jpg, 'teamrig-avatar-400-light.jpg': jpg })), files),
      /gave teamrig-avatar-400-light\.png as image\/jpeg/u,
    );
  });
});

describe('imageSize', () => {
  it('reads a PNG header and a JPEG start-of-frame past the segments before it', () => {
    assert.deepEqual(imageSize(fakePng(1500, 500)), { width: 1500, height: 500 });
    assert.deepEqual(imageSize(fakeJpeg(1584, 396)), { width: 1584, height: 396 });
  });

  it('refuses a file that is neither, or a JPEG with no frame', () => {
    assert.throws(() => imageSize(Buffer.from('GIF89a0000000000')), /neither a PNG nor a JPEG/u);
    assert.throws(() => imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0, 0, 0, 0, 0, 0, 0, 0])), /a JPEG segment does not start|no start-of-frame/u);
    assert.throws(() => imageSize(Buffer.from([0xff, 0xd8, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0])), /does not start with 0xff/u);
  });
});

describe('browserCandidates', () => {
  it('looks for Chrome then Edge under each Windows program folder that is set', () => {
    const found = browserCandidates({ platform: 'win32', env: { ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': '', LOCALAPPDATA: 'C:\\LA' } });
    assert.deepEqual(found, [
      'C:\\PF\\Google\\Chrome\\Application\\chrome.exe', 'C:\\LA\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\PF\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\LA\\Microsoft\\Edge\\Application\\msedge.exe',
    ]);
  });

  it('looks in /Applications and the home Applications folder on macOS', () => {
    const found = browserCandidates({ platform: 'darwin', env: { HOME: '/opt/me' } });
    assert.equal(found[0], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    assert.ok(found.includes('/opt/me/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'));
    assert.equal(browserCandidates({ platform: 'darwin', env: {} }).length, 3);
  });

  it('looks for each browser name in every PATH folder elsewhere', () => {
    const found = browserCandidates({ platform: 'linux', env: { PATH: '/usr/bin::/opt/bin' } });
    assert.deepEqual(found.slice(0, 2), ['/usr/bin/google-chrome', '/opt/bin/google-chrome']);
    assert.ok(found.includes('/opt/bin/microsoft-edge-stable'));
    assert.deepEqual(browserCandidates({ platform: 'linux', env: {} }), []);
  });
});

describe('findBrowser', () => {
  const search = { platform: 'linux', env: { PATH: '/usr/bin' } } as const;

  it('takes a given browser only when it exists', () => {
    assert.equal(findBrowser('/x/chrome', search, () => true), '/x/chrome');
    assert.throws(() => findBrowser('/x/chrome', search, () => false), /no browser at \/x\/chrome/u);
  });

  it('else takes the first candidate that exists, and says how to name one when none does', () => {
    assert.equal(findBrowser(undefined, search, (path) => path === '/usr/bin/chromium'), '/usr/bin/chromium');
    assert.throws(() => findBrowser(undefined, search, () => false), /--browser <path>/u);
  });
});

describe('browserArgs', () => {
  it('runs headless in the given profile, prints the DOM and ends with the page', () => {
    const args = browserArgs('file:///k.html', '/tmp/p');
    assert.ok(args.includes('--headless=new') && args.includes('--dump-dom') && args.includes('--user-data-dir=/tmp/p'));
    assert.equal(args.at(-1), 'file:///k.html');
  });
});

describe('kitTable', () => {
  it('gives one row per shot with each theme\'s files and the size', () => {
    const rows = kitTable().split('\n');
    assert.equal(rows.length, SHOTS.length + 2);
    assert.equal(
      rows[2],
      '| Profile picture (X, LinkedIn, Discord, Slack) | light: [PNG](social/teamrig-avatar-400-light.png), [JPG](social/teamrig-avatar-400-light.jpg); '
      + 'dark: [PNG](social/teamrig-avatar-400-dark.png), [JPG](social/teamrig-avatar-400-dark.jpg) | 400 x 400 |',
    );
    assert.match(rows.at(-1) ?? '', /light: \[PNG\]\(social\/teamrig-icon-transparent-1024-light\.png\); dark: \[PNG\]/u);
  });
});

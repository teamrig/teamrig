import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { KIT_VERSION } from '../core/version.ts';
import {
  BUNDLE_FORMAT,
  BUNDLE_MANIFEST,
  bundleAboveFolder,
  bundleAbovePath,
  bundleHostFilePath,
  bundleHostFolder,
  bundleStamp,
  readManifest,
} from './bundle-format.ts';

describe('bundleHostFolder', () => {
  it("places a project's host folder by host, kind and project, and the person's own under -", () => {
    assert.equal(bundleHostFolder('claude-code', 'project-memory', 'api'), 'hosts/claude-code/project-memory/api');
    assert.equal(bundleHostFolder('claude-code', 'team-skill', undefined), 'hosts/claude-code/team-skill/-');
  });

  it('places a host file below its folder', () => {
    assert.equal(bundleHostFilePath('h', 'k', undefined, 'p/SKILL.md'), 'hosts/h/k/-/p/SKILL.md');
    assert.equal(bundleHostFilePath('h', 'k', 'api', 'MEMORY.md'), 'hosts/h/k/api/MEMORY.md');
  });
});

describe('bundleAbovePath', () => {
  it('places the files of a team above that stays behind under above/<team>/', () => {
    assert.equal(bundleAboveFolder('core'), 'above/core');
    assert.equal(bundleAbovePath('core', 'rules.md'), 'above/core/rules.md');
  });
});

describe('bundleStamp', () => {
  it('stamps the format this teamrig writes and the writing version', () => {
    assert.deepEqual(bundleStamp(), { v: BUNDLE_FORMAT, teamrig: KIT_VERSION });
    assert.deepEqual(bundleStamp('9.9.9'), { v: BUNDLE_FORMAT, teamrig: '9.9.9' });
  });

  it('starts the format at 1, so a manifest without the field is never a bundle', () => {
    assert.ok(BUNDLE_FORMAT >= 1);
  });
});

describe('readManifest', () => {
  it('reads back what bundleStamp writes, with the rest of the manifest', () => {
    const text = JSON.stringify({ ...bundleStamp(), teams: ['a'] });
    const read = readManifest(text);
    assert.equal(read.kind, 'read');
    if (read.kind === 'read') {
      assert.equal(read.format, BUNDLE_FORMAT);
      assert.deepEqual(read.manifest['teams'], ['a']);
    }
  });

  it('reads an older format than it knows', () => {
    assert.equal(readManifest(JSON.stringify({ v: 1 }), 3).kind, 'read');
  });

  it('writes format 5, which a format-4 importer refuses for its teams above, and still reads format 4', () => {
    assert.equal(BUNDLE_FORMAT, 5);
    assert.equal(readManifest(JSON.stringify({ v: 5 }), 4).kind, 'refused');
    assert.equal(readManifest(JSON.stringify({ v: 4 })).kind, 'read');
  });

  it('refuses a newer format and names the writer and the version to update to', () => {
    const read = readManifest(JSON.stringify({ v: BUNDLE_FORMAT + 1, teamrig: '9.0.0' }));
    assert.deepEqual(read, {
      kind: 'refused',
      reason:
        `${BUNDLE_MANIFEST} is bundle format ${BUNDLE_FORMAT + 1}, written by teamrig 9.0.0; this teamrig reads up ` +
        `to format ${BUNDLE_FORMAT}. Update teamrig on this machine, then import again.`,
    });
  });

  it('refuses a newer format without a writer, leaving the writer out', () => {
    const read = readManifest(JSON.stringify({ v: 2, teamrig: 7 }), 1);
    assert.equal(read.kind, 'refused');
    if (read.kind === 'refused') {
      assert.match(read.reason, /is bundle format 2; this teamrig reads up to format 1\./);
    }
  });

  for (const [name, text] of [
    ['no JSON', 'not json'],
    ['a JSON array', '[1]'],
    ['no format', '{"teams":[]}'],
    ['format 0', '{"v":0}'],
    ['a damaged format', '{"v":"1"}'],
    ['a fractional format', '{"v":1.5}'],
  ] as const) {
    it(`refuses a manifest with ${name} as no bundle`, () => {
      const read = readManifest(text);
      assert.equal(read.kind, 'refused');
      if (read.kind === 'refused') {
        assert.match(read.reason, /this folder holds no teamrig bundle$/);
      }
    });
  }
});

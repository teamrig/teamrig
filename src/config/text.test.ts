import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REGISTER } from './defaults.ts';
import { parseConfigText } from './text.ts';
import { CONFIG_VERSION } from './types.ts';

const HOME = '/u';

const ROSTER = { sessions: ['alpha'], roles: { lead: 'alpha' } };

describe('parseConfigText', () => {
  it('reads the priority names of a version 1 file, migrated in memory', () => {
    const tiers = [{ id: 1, name: 'now' }, { id: 7, name: 'someday' }];
    const read = parseConfigText(JSON.stringify({ ...ROSTER, configVersion: 1, register: { tiers } }), HOME);
    assert.equal(read.status, 'loaded');
    if (read.status === 'loaded') {
      assert.deepEqual(read.config.register.priorities, tiers);
      assert.equal(read.pending?.fromVersion, 1);
      assert.deepEqual(read.issues, []);
    }
  });

  it('falls back to the default priorities when the file names none', () => {
    const read = parseConfigText(JSON.stringify({ ...ROSTER, configVersion: CONFIG_VERSION }), HOME);
    assert.equal(read.status === 'loaded' && read.config.register.priorities, DEFAULT_REGISTER.priorities);
  });

  it('reads each ~ path key from the home folder and keeps any other path as written (T5936)', () => {
    const text = JSON.stringify({
      ...ROSTER,
      configVersion: CONFIG_VERSION,
      team: { id: 'app', project: '~/work/app' },
      launch: { alpha: { project: '/srv/alpha' } },
      refresh: { handoverDir: '~' },
    });
    const read = parseConfigText(text, HOME);
    assert.equal(read.status, 'loaded');
    if (read.status === 'loaded') {
      assert.equal(read.config.team?.project, '/u/work/app');
      assert.equal(read.config.launch['alpha']?.project, '/srv/alpha');
      assert.equal(read.config.refresh.handoverDir, '/u');
    }
  });

  it("reads a project key naming a repository as that repository's main checkout, from ~ too (T5943)", () => {
    const text = JSON.stringify({
      ...ROSTER,
      configVersion: CONFIG_VERSION,
      team: { id: 'app', project: 'app' },
      launch: { alpha: { project: 'web' } },
      delivery: { repos: { app: { mainCheckout: '~/work/app' }, web: { mainCheckout: '/srv/web' } } },
    });
    const read = parseConfigText(text, HOME);
    assert.equal(read.status, 'loaded');
    if (read.status === 'loaded') {
      assert.deepEqual(read.issues, []);
      assert.equal(read.config.team?.project, '/u/work/app');
      assert.equal(read.config.launch['alpha']?.project, '/srv/web');
    }
  });

  it('reports text it cannot read, with the reason', () => {
    assert.deepEqual(parseConfigText('{ not json', HOME).status, 'unreadable');
    assert.deepEqual(parseConfigText('[1]', HOME), { status: 'unreadable', issue: { path: '', message: 'expected a JSON object at the top level' } });
    const read = parseConfigText(JSON.stringify({ configVersion: 'one' }), HOME);
    assert.equal(read.status === 'unreadable' && read.issue.path, 'configVersion');
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bundleFilePath } from './bundle-format.ts';
import { bundlePathProblem, parseBundleManifest } from './bundle-manifest.ts';

const SHA = 'a'.repeat(64);

function manifest(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    teamrig: '1.2.3',
    teams: [{ name: 'core' }, { name: 'web', parent: 'core' }],
    highestId: 42,
    tokens: ['kitHome', 'project:web'],
    files: [{ team: 'web', path: 'notes/a.md', size: 3, sha256: SHA }],
    ...fields,
  };
}

describe('bundleFilePath', () => {
  it('puts a team file under teams/<team>/', () => {
    assert.equal(bundleFilePath('web', 'notes/a.md'), 'teams/web/notes/a.md');
  });
});

describe('bundlePathProblem', () => {
  it('takes a relative path with forward slashes', () => {
    assert.equal(bundlePathProblem('state/inbox/lead.md'), undefined);
    assert.equal(bundlePathProblem('.hidden/x.json'), undefined);
  });

  for (const [what, path, problem] of [
    ['an empty path', '', /is empty/],
    ['a backslash', 'notes\\a.md', /backslash/],
    ['an absolute path', '/etc/passwd', /is absolute/],
    ['a drive letter', 'C:/x', /colon/],
    ['an alternate data stream', 'notes/a.md:hidden', /colon/],
    ['a .. segment', 'notes/../../x', /\.\. segment/],
    ['a . segment', './x', /\. segment/],
    ['an empty segment', 'notes//a.md', /empty segment/],
    ['a trailing dot', 'notes/a.', /ends in a dot or a space/],
    ['a trailing space', 'notes /a.md', /ends in a dot or a space/],
    ['a device name', 'notes/NUL', /device name/],
    ['a device name with an extension', 'con.txt', /device name/],
    ['a numbered device name', 'x/Com1.log', /device name/],
    ['a refused character', 'notes/a?.md', /character Windows refuses/],
    ['a control character', 'notes/a\u0001.md', /character Windows refuses/],
  ] as const) {
    it(`refuses ${what}`, () => {
      assert.match(bundlePathProblem(path) ?? '', problem);
    });
  }

  it('keeps a name that only starts with a device name', () => {
    assert.equal(bundlePathProblem('console.md'), undefined);
    assert.equal(bundlePathProblem('nullable/a.md'), undefined);
  });
});

describe('parseBundleManifest', () => {
  it('reads the teams with their parents, the id, tokens, files and writer', () => {
    const read = parseBundleManifest(1, manifest());
    assert.deepEqual(read, {
      ok: true,
      value: {
        format: 1,
        writer: '1.2.3',
        teams: [
          { name: 'core', parent: undefined },
          { name: 'web', parent: 'core' },
        ],
        highestId: 42,
        tokens: ['kitHome', 'project:web'],
        files: [{ team: 'web', path: 'notes/a.md', size: 3, sha256: SHA, binary: false }],
        hostFiles: [],
        above: [],
      },
    });
  });

  it('reads the AI CLI files of a format-3 manifest, a project or none', () => {
    const hostFiles = [
      { host: 'claude-code', kind: 'project-memory', project: 'web', path: 'MEMORY.md', size: 4, sha256: SHA },
      { host: 'claude-code', kind: 'team-skill', path: 'web-ship/SKILL.md', size: 5, sha256: SHA },
    ];
    const read = parseBundleManifest(3, manifest({ v: 3, hostFiles }));
    assert.deepEqual(read.ok && read.value.hostFiles, [
      { host: 'claude-code', kind: 'project-memory', project: 'web', path: 'MEMORY.md', size: 4, sha256: SHA },
      { host: 'claude-code', kind: 'team-skill', project: undefined, path: 'web-ship/SKILL.md', size: 5, sha256: SHA },
    ]);
  });

  it('keeps one path in two hosts, kinds or projects apart', () => {
    const hostFiles = [
      { host: 'claude-code', kind: 'project-memory', project: 'web', path: 'MEMORY.md', size: 1, sha256: SHA },
      { host: 'claude-code', kind: 'project-memory', project: 'api', path: 'MEMORY.md', size: 1, sha256: SHA },
      { host: 'codex', kind: 'project-memory', project: 'web', path: 'MEMORY.md', size: 1, sha256: SHA },
      { host: 'claude-code', kind: 'team-skill', path: 'MEMORY.md', size: 1, sha256: SHA },
    ];
    assert.equal(parseBundleManifest(2, manifest({ hostFiles })).ok, true);
  });

  for (const [what, entry, problem] of [
    ['a host file that is no object', 'x', /"hostFiles" holds an entry that is no object/],
    ['a host file with no AI CLI id', { host: 'Claude', kind: 'team-skill', path: 'a', size: 1, sha256: SHA }, /no AI CLI id/],
    ['a host file of an unknown kind', { host: 'claude-code', kind: 'settings', path: 'a', size: 1, sha256: SHA }, /no kind this teamrig knows \(project-memory, team-skill\)/],
    ['a project that escapes', { host: 'claude-code', kind: 'project-memory', project: '..', path: 'a', size: 1, sha256: SHA }, /"project" is no plain folder name/],
    ['the no-project name as a project', { host: 'claude-code', kind: 'project-memory', project: '-', path: 'a', size: 1, sha256: SHA }, /"project" is no plain folder name/],
    ['a project that is no string', { host: 'claude-code', kind: 'project-memory', project: 3, path: 'a', size: 1, sha256: SHA }, /"project" is no plain folder name/],
    ['a host file with no path', { host: 'claude-code', kind: 'team-skill', size: 1, sha256: SHA }, /a file of hosts\/claude-code\/team-skill\/- with no path/],
    ['a host file path that escapes', { host: 'claude-code', kind: 'team-skill', path: '../../x', size: 1, sha256: SHA }, /"\.\.\/\.\.\/x" of hosts\/claude-code\/team-skill\/- holds a \.\. segment/],
    ['a host file with no sha256', { host: 'claude-code', kind: 'team-skill', path: 'a', size: 1 }, /has no size or sha256/],
  ] as const) {
    it(`refuses ${what}, naming the manifest`, () => {
      const read = parseBundleManifest(2, manifest({ hostFiles: [entry] }));
      assert.equal(read.ok, false);
      if (!read.ok) {
        assert.match(read.problem, /^bundle\.json: /);
        assert.match(read.problem, problem);
      }
    });
  }

  it('refuses a "hostFiles" that is no list', () => {
    const read = parseBundleManifest(2, manifest({ hostFiles: {} }));
    assert.deepEqual(read, { ok: false, problem: 'bundle.json: "hostFiles" is no list of files' });
  });

  it('refuses two host files of one folder differing only by case', () => {
    const hostFiles = [
      { host: 'claude-code', kind: 'project-memory', project: 'web', path: 'Memory.md', size: 1, sha256: SHA },
      { host: 'claude-code', kind: 'project-memory', project: 'web', path: 'memory.md', size: 1, sha256: SHA },
    ];
    const read = parseBundleManifest(2, manifest({ hostFiles }));
    assert.match(read.ok ? '' : read.problem, /memory\.md of hosts\/claude-code\/project-memory\/web clashes with Memory\.md/);
  });

  it('reads the teams above that stay behind, with their parents and files', () => {
    const rules = { path: 'rules.md', size: 7, sha256: SHA };
    const context = { path: 'context.json', size: 9, sha256: SHA };
    const above = [{ name: 'org', files: [context] }, { name: 'dept', parent: 'org', files: [rules, context] }];
    const read = parseBundleManifest(5, manifest({ v: 5, above }));
    assert.deepEqual(read.ok && read.value.above, [
      { name: 'org', parent: undefined, files: [context] },
      { name: 'dept', parent: 'org', files: [rules, context] },
    ]);
  });

  const CONTEXT = { path: 'context.json', size: 1, sha256: SHA };
  for (const [what, above, problem] of [
    ['an "above" that is no list', {}, /"above" is no list of teams/],
    ['a team above with a bad id', [{ name: '../x', files: [CONTEXT] }], /"above" holds an entry with no team id/],
    ['a team above with a bad parent', [{ name: 'org', parent: '..', files: [CONTEXT] }], /team org, whose "parent" is no team id/],
    ['a team above that is bundled', [{ name: 'core', files: [CONTEXT] }], /"above" names team core, which "teams" holds/],
    ['a team above named twice', [{ name: 'org', files: [CONTEXT] }, { name: 'org', files: [CONTEXT] }], /"above" names team org twice/],
    ['a team above with no files list', [{ name: 'org' }], /above\/org with no list of files/],
    ['a team above with another file', [{ name: 'org', files: [CONTEXT, { ...CONTEXT, path: '../x' }] }], /neither rules\.md nor context\.json/],
    ['a team above with a file named twice', [{ name: 'org', files: [CONTEXT, CONTEXT] }], /names file context\.json of above\/org twice/],
    ['a team above with no sha256', [{ name: 'org', files: [{ path: 'context.json', size: 1 }] }], /context\.json of above\/org has no size or sha256/],

  ] as const) {
    it(`refuses ${what}, naming the manifest`, () => {
      const read = parseBundleManifest(5, manifest({ above }));
      assert.equal(read.ok, false);
      if (!read.ok) {
        assert.match(read.problem, /^bundle\.json: /);
        assert.match(read.problem, problem);
      }
    });
  }

  it('reads a manifest with no writer', () => {
    const read = parseBundleManifest(1, manifest({ teamrig: undefined }));
    assert.equal(read.ok && read.value.writer, undefined);
  });

  it('reads a file marked binary, and one with no mark as text', () => {
    const read = parseBundleManifest(2, manifest({ files: [{ team: 'web', path: 'logo.png', size: 3, sha256: SHA, binary: true }, { team: 'web', path: 'a.md', size: 3, sha256: SHA }] }));
    assert.deepEqual(read.ok && read.value.files.map((file) => [file.path, file.binary]), [['logo.png', true], ['a.md', false]]);
  });

  for (const [what, fields, problem] of [
    ['no teams', { teams: [] }, /"teams" is no list/],
    ['a team with a bad id', { teams: [{ name: 'Web' }] }, /no team id/],
    ['a bad parent', { teams: [{ name: 'web', parent: 3 }] }, /team web's "parent" is no team id/],
    ['a team named twice', { teams: [{ name: 'web' }, { name: 'web' }] }, /names team web twice/],
    ['no highest id', { highestId: -1 }, /"highestId" is no task number/],
    ['a bad token', { tokens: ['home'] }, /"tokens" is no list of token names/],
    ['no files list', { files: {} }, /"files" is no list/],
    ['a file entry that is no object', { files: ['x'] }, /no object/],
    ['a file of an unnamed team', { files: [{ team: 'api', path: 'a', size: 1, sha256: SHA }] }, /of api, which "teams" does not name/],
    ['a file with no path', { files: [{ team: 'web', size: 1, sha256: SHA }] }, /with no path/],
    ['a file path that escapes', { files: [{ team: 'web', path: '../core/config.json', size: 1, sha256: SHA }] }, /"\.\.\/core\/config\.json" of team web holds a \.\. segment/],
    ['a file with no sha256', { files: [{ team: 'web', path: 'a', size: 1, sha256: 'x' }] }, /has no size or sha256/],
    ['a file with a bad size', { files: [{ team: 'web', path: 'a', size: 1.5, sha256: SHA }] }, /has no size or sha256/],
    ['a file with a bad binary mark', { files: [{ team: 'web', path: 'a', size: 1, sha256: SHA, binary: 'yes' }] }, /file a of team web has a "binary" that is neither true nor false/],
    [
      'two files differing only by case',
      {
        files: [
          { team: 'web', path: 'Notes/a.md', size: 1, sha256: SHA },
          { team: 'web', path: 'notes/A.md', size: 1, sha256: SHA },
        ],
      },
      /notes\/A\.md of team web clashes with Notes\/a\.md/,
    ],
    [
      'two files differing only by Unicode form',
      {
        files: [
          { team: 'web', path: 'notes/café.md', size: 1, sha256: SHA },
          { team: 'web', path: 'notes/café.md', size: 1, sha256: SHA },
        ],
      },
      /of team web clashes with notes\/café\.md, which differs only by case or Unicode form/,
    ],
  ] as const) {
    it(`refuses ${what}, naming the manifest`, () => {
      const read = parseBundleManifest(1, manifest(fields));
      assert.equal(read.ok, false);
      if (!read.ok) {
        assert.match(read.problem, /^bundle\.json: /);
        assert.match(read.problem, problem);
      }
    });
  }

  it('keeps the same path in two teams apart', () => {
    const files = [
      { team: 'core', path: 'notes/a.md', size: 1, sha256: SHA },
      { team: 'web', path: 'notes/a.md', size: 1, sha256: SHA },
    ];
    assert.equal(parseBundleManifest(1, manifest({ files })).ok, true);
  });
});

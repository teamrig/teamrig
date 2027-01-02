import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DEFAULT_GITHUB } from '../../src/config/defaults.ts';
import { areaLabelSpec } from '../../src/issues/managed-labels.ts';
import { DESIGN_LABEL_SPEC } from '../../src/issues/design-label.ts';
import { parseLabelFile } from '../../src/issues/label-file.ts';
import { profileFor, readProfiles } from '../ship/repos.ts';
import { formInputs, formLabels, ISSUE_FORMS, PULL_SECTIONS, sectionsOf } from './github-format.ts';

const read = (path: string): string => readFileSync(new URL(`../../.github/${path}`, import.meta.url), 'utf8');

describe('formInputs and formLabels', () => {
  it('reads the inputs, skipping markdown, and the labels line', () => {
    const yaml = [
      'name: x',
      'labels: [bug, p1]',
      'body:',
      '  - type: markdown',
      '    attributes:',
      '      value: hello',
      '  - type: textarea',
      '    attributes:',
      '      label: What happened',
      '    validations:',
      '      required: true',
      '  - type: input',
      '    attributes:',
      '      label: Version',
      '',
    ].join('\n');
    assert.deepEqual(formInputs(yaml), [
      { label: 'What happened', required: true },
      { label: 'Version', required: false },
    ]);
    assert.deepEqual(formLabels(yaml), ['bug', 'p1']);
    assert.deepEqual(formLabels('name: x\n'), []);
  });

  it('refuses an input with no label', () => {
    assert.throws(() => formInputs('body:\n  - type: input\n    id: x\n'), /has no label/);
  });
});

describe('.github issue forms, labels and pull request template', () => {
  const labels = parseLabelFile(read('labels.json'));
  const names = new Set(labels.map((label) => label.name));
  const forms = readdirSync(new URL('../../.github/ISSUE_TEMPLATE/', import.meta.url)).filter((file) => file !== 'config.yml');

  it('has exactly the forms ISSUE_FORMS lists', () => {
    assert.deepEqual(forms.sort(), Object.keys(ISSUE_FORMS).map((form) => `${form}.yml`).sort());
  });

  for (const [form, { label, sections }] of Object.entries(ISSUE_FORMS)) {
    it(`${form}.yml sets its type label and asks for its sections, in order`, () => {
      const yaml = read(`ISSUE_TEMPLATE/${form}.yml`);
      assert.deepEqual(formLabels(yaml), [label]);
      assert.deepEqual(formInputs(yaml), sections.map(({ name, required }) => ({ label: name, required })));
    });
  }

  it('opens every issue form with a required TL;DR, so each body starts with what it is about (T3249)', () => {
    for (const form of Object.keys(ISSUE_FORMS)) {
      assert.deepEqual(formInputs(read(`ISSUE_TEMPLATE/${form}.yml`))[0], { label: 'TL;DR', required: true }, form);
    }
  });

  it('tells an outsider the task and design forms are the maintainers\', and a feature waits for the accept label (T4326)', () => {
    for (const form of ['task', 'design']) {
      assert.match(read(`ISSUE_TEMPLATE/${form}.yml`), /^description: Maintainers only\. /m, `${form}.yml`);
    }
    const feature = read('ISSUE_TEMPLATE/feature.yml');
    assert.match(feature, /waits for triage/);
    assert.ok(feature.includes(`labels it \`${DEFAULT_GITHUB.acceptLabel}\``), 'feature.yml names the accept label');
    assert.ok(read('ISSUE_TEMPLATE/task.yml').includes(`labels it \`${DEFAULT_GITHUB.acceptLabel}\``), 'task.yml names the accept label');
  });

  it('takes no blank issue and sends a vulnerability to a private advisory', () => {
    const config = read('ISSUE_TEMPLATE/config.yml');
    assert.match(config, /^blank_issues_enabled: false$/m);
    assert.match(config, /^ {4}url: https:\/\/github\.com\/teamrig\/teamrig\/security\/advisories\/new$/m);
  });

  it('links the repository under its organization, not the account it left (T4326)', () => {
    let links = 0;
    for (const file of [...forms, 'config.yml']) {
      // Each link is parsed as a URL and its host compared whole, so a look-alike host cannot pass for github.com.
      const owners = [...read(`ISSUE_TEMPLATE/${file}`).matchAll(/https:\/\/[^\s'"()]+/g)]
        .map(([link]) => new URL(link))
        .filter((url) => url.hostname === 'github.com' && url.pathname.split('/')[2] === 'teamrig')
        .map((url) => url.pathname.split('/')[1]);
      links += owners.length;
      assert.deepEqual(owners.filter((owner) => owner !== 'teamrig'), [], `${file} links another owner's teamrig`);
    }
    assert.ok(links > 0, 'the templates link no teamrig repository');
  });

  it('lists every label the forms, the format checks and the import use', () => {
    const used = [...Object.values(ISSUE_FORMS).map((form) => form.label), 'p1', 'p2', 'p3', 'needs-format', 'duplicate', DEFAULT_GITHUB.acceptLabel];
    for (const name of used) {
      assert.ok(names.has(name), `labels.json lacks ${name}`);
    }
  });

  it('lists every area label the issues are routed by, in the one area colour (T6876)', () => {
    const areas = labels.filter((label) => label.name.startsWith('area:'));
    const routed = ['budget', 'ci', 'cli', 'docs', 'github', 'guards', 'hooks', 'pane', 'register'];
    assert.deepEqual(areas.map((label) => label.name).sort(), routed.map((area) => `area:${area}`));
    for (const { name, color, description } of areas) {
      assert.equal(color, areaLabelSpec(name).color, name);
      assert.match(description, /^Area: /, name);
    }
  });

  it('lists the design label as teamrig makes it, so the form and the code agree (T3096)', () => {
    assert.deepEqual(labels.find((label) => label.name === DESIGN_LABEL_SPEC.name), DESIGN_LABEL_SPEC);
  });

  it("asks for the write-issue skill's bug report sections, in order, the maintainer's regressions only in the skill (T7749)", () => {
    const skill = readFileSync(new URL('../../plugins/teamrig/skills/write-issue/SKILL.md', import.meta.url), 'utf8');
    const section = /^### A bug report\n([\s\S]*?)^## /m.exec(skill)?.[1] ?? '';
    const asked = [...section.matchAll(/^- \*\*([^*]+)\*\*:/gm)].map((match) => match[1]);
    const bug = ISSUE_FORMS['bug'];
    assert.ok(bug !== undefined, 'ISSUE_FORMS has no bug form');
    assert.deepEqual(asked, [...bug.sections.map(({ name }) => name), 'Regressions considered']);
  });

  it('asks a bug for its evidence scrubbed: tokens, cookies, paths, names and a cropped screenshot (T7749)', () => {
    const yaml = read('ISSUE_TEMPLATE/bug.yml').replace(/\s+/g, ' ');
    for (const word of ['tokens', 'cookies and auth headers', 'home-folder paths', 'host and user names', 'crop or blur a screenshot']) {
      assert.ok(yaml.includes(word), word);
    }
  });

  it('gives the pull request template its sections, in order', () => {
    assert.deepEqual(sectionsOf(read('pull_request_template.md')), PULL_SECTIONS);
  });

  it('asks a pull request note only for sections the template has, so the ship tool never refuses one it lacks (T4661)', () => {
    for (const name of profileFor(readProfiles(), 'teamrig/teamrig').pullSections) {
      assert.ok(PULL_SECTIONS.includes(name), `pullSections names ${name}, which the template lacks`);
    }
  });
});

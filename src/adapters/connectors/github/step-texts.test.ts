import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stepTexts } from './step-texts.ts';

const checks = stepTexts['codehost.change-checks'] ?? '';
/** Each code scanning read the step names, as the reader would type it. */
const scans = [...checks.matchAll(/`(teamrig gh -- api [^`]*code-scanning[^`]*)`/gu)].map((match) => match[1] ?? '');

describe("GitHub's text of the change-checks step", () => {
  // GitHub files a pull request's scan under its merge ref: the head ref answers an empty list, which reads as no alerts.
  it("reads the analyses, then the open alerts, at the pull request's merge ref", () => {
    assert.deepEqual(
      scans.map((line) => /code-scanning\/([a-z]+)/u.exec(line)?.[1]),
      ['analyses', 'alerts'],
    );
    for (const line of scans) {
      assert.ok(line.includes('-f ref=refs/pull/<number>/merge'), line);
    }
    assert.ok(scans[1]?.includes('-f state=open'));
    assert.doesNotMatch(checks, /refs\/pull\/<number>\/head/u);
  });

  it('types the query as fields of a GET, as cmd splits a line at an ampersand and -f alone would send a POST', () => {
    for (const line of scans) {
      assert.ok(line.includes(' -X GET '), line);
      assert.ok(!line.includes('&'), line);
    }
  });

  it('takes an empty alert list with no analysis, and a refused read, as no verdict', () => {
    assert.match(checks, /no analysis[^.]*never read it as no alerts/u);
    assert.match(checks, /403 or 404[^.]*never read it as no alerts/u);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CliHarness } from '../../testing/cli-harness.ts';
import { EXIT } from '../runtime.ts';
import { indentedRun } from './install-indent.ts';

describe('indentedRun', () => {
  it("indents the step's stdout under its STEP line and passes its stderr on as written", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const runtime = new CliHarness().runtime({}, { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) });

    const code = await indentedRun(runtime, async (indented) => {
      indented.out.stdout('INSTALLED the logon check');
      indented.out.stderr('refused: no logon entry');
      return EXIT.failed;
    });

    assert.equal(code, EXIT.failed);
    assert.deepEqual(stdout, ['  INSTALLED the logon check']);
    assert.deepEqual(stderr, ['refused: no logon entry']);
  });
});

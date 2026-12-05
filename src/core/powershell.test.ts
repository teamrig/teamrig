import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { powerShellErrorText, powerShellRequest } from './powershell.ts';

/** What Windows PowerShell 5.1 wrote on a fresh profile for `throw 'boom'` under -EncodedCommand, captured 12-05. */
const FRESH_PROFILE_STDERR = '#< CLIXML\r\n<Objs xmlns="http://schemas.microsoft.com/powershell/2004/04">'
  + '<Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T><T>System.Object</T></TN>'
  + '<MS><I64 N="SourceId">1</I64><PR N="Record"><AV>Preparing modules for first use.</AV><AI>0</AI><Nil /><PI>-1</PI>'
  + '<PC>-1</PC><T>Completed</T><SR>-1</SR><SD> </SD></PR></MS></Obj>'
  + '<S S="Error">boom_x000D__x000A_</S><S S="Error">At line:3 char:1_x000D__x000A_</S>'
  + '<S S="Error">+ throw \'boom\'_x000D__x000A_</S></Objs>';

describe('powerShellErrorText', () => {
  it('reads the error lines out of CLIXML, leaving the progress record out', () => {
    assert.equal(powerShellErrorText(FRESH_PROFILE_STDERR), "boom\r\nAt line:3 char:1\r\n+ throw 'boom'\r\n");
  });

  it('decodes XML entities and an escaped literal _x', () => {
    const stderr = '#< CLIXML\r\n<Objs><S S="Error">a &lt;b&gt; &amp; &quot;c&quot; _x005F_x0041_</S></Objs>';
    assert.equal(powerShellErrorText(stderr), 'a <b> & "c" _x0041_');
  });

  it('gives nothing for CLIXML holding only progress', () => {
    assert.equal(powerShellErrorText('#< CLIXML\r\n<Objs><Obj S="progress" RefId="0"><MS></MS></Obj></Objs>'), '');
  });

  it('gives any other stderr as it is', () => {
    assert.equal(powerShellErrorText('\nAdd-Type : boom\nat line 2\n'), '\nAdd-Type : boom\nat line 2\n');
  });
});

describe('powerShellRequest', () => {
  it('runs Windows PowerShell with no profile and no prompts', () => {
    const request = powerShellRequest('Get-Date');
    assert.equal(request.program, 'powershell.exe');
    assert.deepEqual(request.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    assert.equal(request.args.length, 4);
  });

  it('carries the script as UTF-16LE base64, quotes and all characters intact', () => {
    const script = `Write-Output 'it''s "quoted"' # café\n$x = 1`;
    const encoded = powerShellRequest(script).args[3] ?? '';
    assert.match(encoded, /^[A-Za-z0-9+/]+=*$/);
    assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), script);
  });
});

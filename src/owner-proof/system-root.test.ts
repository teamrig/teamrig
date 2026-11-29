import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { driveFolderProblem, systemRootOfLoadedModules } from './system-root.ts';

describe('driveFolderProblem', () => {
  it('accepts a drive-letter folder, with or without a trailing backslash', () => {
    for (const root of ['C:\\Windows', 'c:\\WINDOWS\\', 'D:\\Win dows\\Sub']) assert.equal(driveFolderProblem(root), undefined, root);
  });

  it('refuses every root that is not a drive-letter folder', () => {
    const refused = [
      '',
      'Windows',
      '.\\Windows',
      '\\Windows',
      'C:Windows',
      'C:\\',
      'C:/Windows',
      '\\\\srv\\share',
      '//srv/share',
      '\\\\?\\C:\\Windows',
      '\\\\.\\C:\\Windows',
      'C:\\Windows\\..\\Temp',
      'C:\\.\\Windows',
      'C:\\Windows.',
      'C:\\Windows \\',
      'C:\\a\\\\b',
      'C:\\Win:dows',
      'C:\\Win\u0001dows',
    ];
    for (const root of refused) assert.notEqual(driveFolderProblem(root), undefined, JSON.stringify(root));
  });
});

describe('systemRootOfLoadedModules', () => {
  it('reads the folder above System32\\ntdll.dll, whatever its case', () => {
    assert.equal(systemRootOfLoadedModules(['C:\\Program Files\\nodejs\\node.exe', 'C:\\WINDOWS\\SYSTEM32\\ntdll.dll']), 'C:\\WINDOWS');
    assert.equal(systemRootOfLoadedModules(['c:\\windows\\system32\\NTDLL.DLL', 'C:\\Windows\\System32\\ntdll.dll']), 'C:\\Windows');
  });

  it('reads nothing when no module, two folders or a non-drive folder name ntdll', () => {
    assert.equal(systemRootOfLoadedModules([]), undefined);
    assert.equal(systemRootOfLoadedModules(['C:\\Windows\\System32\\kernel32.dll', 'C:\\Windows\\SysWOW64\\ntdll.dll']), undefined);
    assert.equal(systemRootOfLoadedModules(['C:\\Windows\\System32\\ntdll.dll', 'D:\\Windows\\System32\\ntdll.dll']), undefined);
    assert.equal(systemRootOfLoadedModules(['\\\\srv\\share\\System32\\ntdll.dll']), undefined);
    assert.equal(systemRootOfLoadedModules(['\\\\?\\C:\\Windows\\System32\\ntdll.dll']), undefined);
  });
});

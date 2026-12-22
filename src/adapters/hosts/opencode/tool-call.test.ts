import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toolCallShape, isOpenCodeToolName } from './tool-call.ts';

describe('an OpenCode tool call', () => {
  const shape = toolCallShape('win32');

  it('reads a shell call with the Windows dialect and its command', () => {
    const call = shape.normalize('bash', { command: 'git push origin HEAD' });
    assert.equal(call.kind, 'shell');
    assert.equal(call.kind === 'shell' ? call.dialect : undefined, 'powershell');
    assert.deepEqual(call.kind === 'shell' ? call.readings : [], ['git push origin HEAD']);
  });

  it('reads a shell call on Linux with the bash dialect', () => {
    const call = toolCallShape('linux').normalize('shell', { cmd: 'ls -la' });
    assert.equal(call.kind === 'shell' ? call.dialect : undefined, 'bash');
  });

  it('reads a read with its path', () => {
    const call = shape.normalize('read', { filePath: 'C:\\work\\app\\a.txt' });
    assert.equal(call.kind, 'read');
    assert.equal(call.kind === 'read' ? call.path : undefined, 'C:\\work\\app\\a.txt');
  });

  it('reads a write as a whole edit and an edit as a replacement', () => {
    const write = shape.normalize('write', { filePath: 'a.txt', content: 'new' });
    assert.equal(write.kind, 'edit');
    assert.deepEqual(write.kind === 'edit' ? write.files[0]?.change : undefined, { kind: 'whole', text: 'new' });
    const edit = shape.normalize('edit', { filePath: 'a.txt', oldString: 'old', newString: 'new' });
    assert.equal(edit.kind === 'edit' ? edit.files[0]?.change?.kind : undefined, 'replacements');
  });

  it('reads grep as a content search and glob as a name search', () => {
    const grep = shape.normalize('grep', { path: '/work', pattern: 'secret' });
    assert.equal(grep.kind === 'search' ? grep.showsContent : undefined, true);
    const included = shape.normalize('grep', { path: '/work', pattern: 'secret', include: '*.ts' });
    assert.equal(included.kind === 'search' ? included.glob : undefined, '*.ts');
    const glob = shape.normalize('glob', { path: '/work', pattern: '**/*.ts' });
    assert.equal(glob.kind === 'search' ? glob.showsContent : undefined, false);
  });

  it('reads the v2 skill id and websearch query fields', () => {
    const skill = shape.normalize('skill', { id: 'teamrig-guide' });
    assert.equal(skill.kind === 'skill' ? skill.skill : undefined, 'teamrig-guide');
    const web = shape.normalize('websearch', { query: 'teamrig docs' });
    assert.equal(web.kind === 'web' ? web.url : undefined, undefined);
    assert.equal(web.kind === 'web' ? web.input['query'] : undefined, 'teamrig docs');
  });

  it('reads a subagent, a skill and a question by their own fields', () => {
    assert.equal(shape.normalize('task', { subagent_type: 'probe-helper' }).kind, 'helper');
    const skill = shape.normalize('skill', { name: 'teamrig-guide' });
    assert.equal(skill.kind === 'skill' ? skill.skill : undefined, 'teamrig-guide');
    const ask = shape.normalize('question', { questions: [{ prompt: 'Which one?' }] });
    assert.equal(ask.kind === 'ask' ? ask.question : undefined, 'Which one?');
  });

  it('reads an OpenCode patchText as the files it adds, updates, moves and deletes', () => {
    const patchText = [
      '*** Begin Patch',
      '*** Add File: notes.md',
      '+hello',
      '*** Update File: src/app.ts',
      '*** Move to: src/moved.ts',
      '@@',
      '-old',
      '+new',
      '*** Delete File: old.txt',
      '*** End Patch',
    ].join('\n');
    const call = shape.normalize('patch', { patchText });
    assert.equal(call.kind, 'edit');
    const files = call.kind === 'edit' ? call.files : [];
    assert.deepEqual(files.map((file) => file.path), ['notes.md', 'src/app.ts', 'src/moved.ts', 'old.txt']);
    assert.deepEqual(files[0]?.change, { kind: 'whole', text: 'hello\n' });
    assert.deepEqual(files[2]?.texts, ['new']);
  });

  it('exposes a patch that edits a guarded file so the file guards see its path and text', () => {
    const patchText = [
      '*** Begin Patch',
      '*** Add File: app/.env',
      '+API_KEY=secret',
      '*** End Patch',
    ].join('\n');
    const call = shape.normalize('patch', { patchText });
    assert.equal(call.kind, 'edit');
    const files = call.kind === 'edit' ? call.files : [];
    assert.equal(files[0]?.path, 'app/.env');
    assert.deepEqual(files[0]?.change, { kind: 'whole', text: 'API_KEY=secret\n' });
  });

  it('refuses a patch body without Begin/End markers, and an unreadable patch without dropping its text', () => {
    const unwrapped = ['*** Update File: .env', '@@', '-A=1', '+A=2'].join('\n');
    const call = shape.normalize('patch', { patchText: unwrapped });
    const files = call.kind === 'edit' ? call.files : [];
    assert.equal(files[0]?.path, undefined);
    assert.deepEqual(files[0]?.texts, [unwrapped]);
    const broken = shape.normalize('patch', { patchText: 'not a patch' });
    const brokenFiles = broken.kind === 'edit' ? broken.files : [];
    assert.equal(brokenFiles[0]?.path, undefined);
    assert.deepEqual(brokenFiles[0]?.texts, ['not a patch']);
  });

  it('reads a tool no rule names as other, never as safe', () => {
    const call = shape.normalize('some_mcp_tool', { anything: true });
    assert.equal(call.kind, 'other');
    assert.equal(call.name, 'some_mcp_tool');
  });

  it('reads the other input keys and the tools with no field of their own', () => {
    assert.equal(shape.normalize('read', { path: '/a' }).kind, 'read');
    const write = shape.normalize('write', { path: '/a', text: 'x' });
    assert.deepEqual(write.kind === 'edit' ? write.files[0]?.change : undefined, { kind: 'whole', text: 'x' });
    const edit = shape.normalize('edit', { path: '/a', old_string: 'a', new_string: 'b', replace_all: true });
    assert.equal(edit.kind === 'edit' ? edit.files[0]?.change?.kind : undefined, 'replacements');
    assert.equal(shape.normalize('patch', { filePath: '/a' }).kind, 'edit');
    assert.equal(shape.normalize('patch', {}).kind, 'other');
    assert.equal(shape.normalize('websearch', {}).kind, 'web');
    assert.equal(shape.normalize('task', { agent: 'x' }).kind, 'helper');
    assert.equal(shape.normalize('subagent', { agent: 'y' }).kind, 'helper');
    const skill = shape.normalize('skill', { skill: 's' });
    assert.equal(skill.kind === 'skill' ? skill.skill : undefined, 's');
    assert.equal(shape.normalize('question', {}).kind, 'ask');
    assert.equal(shape.normalize('todowrite', {}).kind, 'task-input');
    assert.equal(shape.normalize('todoread', {}).kind, 'task-input');
    assert.equal(shape.normalize('execute', {}).kind, 'other');
    assert.equal(isOpenCodeToolName('bash'), true);
    assert.equal(isOpenCodeToolName('nope'), false);
  });

  it('names its own read and grep tools as its file routes, with no read-before-edit rule', () => {
    assert.deepEqual(shape.fileRoutes, { read: 'the read tool', search: 'the grep tool' });
    assert.equal(shape.normalize('read', { filePath: 'a' }).kind, 'read');
    assert.equal(shape.normalize('grep', { pattern: 'x' }).kind, 'search');
  });
});

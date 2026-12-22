import { isRecord, stringField, type EditedFile, type FileRoutes, type HostDeps, type JsonRecord, type TextReplacement, type ToolCall, type ToolCallShape } from '../../../plugin-api/index.ts';
import { readApplyPatch, type PatchOperation } from './patch-text.ts';

/** Reads one OpenCode tool's arguments into the call the core knows. */
type Reader = (name: string, input: JsonRecord, platform: HostDeps['platform']) => ToolCall;

function pathOf(input: JsonRecord): string | undefined {
  return stringField(input, 'filePath') ?? stringField(input, 'path') ?? stringField(input, 'file');
}

function commandOf(input: JsonRecord): string | undefined {
  return stringField(input, 'command') ?? stringField(input, 'cmd');
}

function shell(name: string, input: JsonRecord, platform: HostDeps['platform']): ToolCall {
  const command = commandOf(input);
  return {
    kind: 'shell',
    name,
    input,
    dialect: platform === 'win32' ? 'powershell' : 'bash',
    command,
    readings: command === undefined ? [] : [command],
  };
}

function wholeWrite(name: string, input: JsonRecord): ToolCall {
  const text = stringField(input, 'content') ?? stringField(input, 'text') ?? stringField(input, 'newString');
  return {
    kind: 'edit',
    name,
    input,
    files: [
      {
        path: pathOf(input),
        texts: text === undefined ? [] : [text],
        change: text === undefined ? undefined : { kind: 'whole', text },
      },
    ],
  };
}

function replacementOf(input: JsonRecord): TextReplacement | undefined {
  const from = stringField(input, 'oldString') ?? stringField(input, 'old_string');
  const to = stringField(input, 'newString') ?? stringField(input, 'new_string');
  if (from === undefined || to === undefined) {
    return undefined;
  }
  return { from, to, all: input['replaceAll'] === true || input['replace_all'] === true };
}

function edit(name: string, input: JsonRecord): ToolCall {
  const replacement = replacementOf(input);
  const text = stringField(input, 'newString') ?? stringField(input, 'new_string');
  return {
    kind: 'edit',
    name,
    input,
    files: [
      {
        path: pathOf(input),
        texts: text === undefined ? [] : [text],
        change: replacement === undefined ? undefined : { kind: 'replacements', replacements: [replacement] },
      },
    ],
  };
}

function patchFilesOf(operation: PatchOperation): readonly EditedFile[] {
  switch (operation.kind) {
    case 'add': {
      const text = operation.addedLines.map((line) => `${line}\n`).join('');
      return [{ path: operation.path, texts: [text], change: { kind: 'whole', text } }];
    }
    case 'delete':
      return [{ path: operation.path, texts: [], change: undefined }];
    case 'update': {
      const texts = operation.addedLines.length === 0 ? [] : [operation.addedLines.join('\n')];
      const source: EditedFile = { path: operation.path, texts, change: undefined };
      return operation.moveTo === undefined ? [source] : [source, { path: operation.moveTo, texts, change: undefined }];
    }
  }
}

function patch(name: string, input: JsonRecord): ToolCall {
  const patchText = stringField(input, 'patchText');
  if (patchText !== undefined) {
    const reading = readApplyPatch(patchText);
    // OpenCode's patch tool passes patchText to Patch.parse as given, so it carries the Begin/End markers; a text it
    // cannot read still exposes its text so a guard scans it, and names no path rather than a safe one.
    const files: readonly EditedFile[] =
      reading.ok && reading.operations.length > 0
        ? reading.operations.flatMap(patchFilesOf)
        : [{ path: undefined, texts: [patchText], change: undefined }];
    return { kind: 'edit', name, input, files };
  }
  const path = pathOf(input);
  if (path === undefined) {
    // A patch that names no one file cannot be read as an edit of a file; a guard reads it as other, never as safe.
    return { kind: 'other', name, input };
  }
  return { kind: 'edit', name, input, files: [{ path, texts: [], change: undefined }] };
}

function search(name: string, input: JsonRecord, showsContent: boolean): ToolCall {
  const pattern = stringField(input, 'pattern');
  const include = stringField(input, 'include');
  return {
    kind: 'search',
    name,
    input,
    path: stringField(input, 'path'),
    glob: showsContent ? include ?? pattern : pattern ?? include,
    showsContent,
    // No spec holds OpenCode's real match line shape yet; a line is never read as a path until one does.
    linesNamePaths: false,
  };
}

function firstQuestionOf(input: JsonRecord): string | undefined {
  const questions: unknown = input['questions'];
  const first = Array.isArray(questions) ? questions.find(isRecord) : undefined;
  return first === undefined ? undefined : stringField(first, 'question') ?? stringField(first, 'prompt');
}

const READERS = {
  bash: shell,
  shell: shell,
  read: (name, input) => ({ kind: 'read', name, input, path: pathOf(input) }),
  write: wholeWrite,
  edit,
  patch,
  glob: (name, input) => search(name, input, false),
  grep: (name, input) => search(name, input, true),
  webfetch: (name, input) => ({ kind: 'web', name, input, url: stringField(input, 'url') }),
  websearch: (name, input) => ({ kind: 'web', name, input, url: stringField(input, 'url') }),
  task: (name, input) => ({ kind: 'helper', name, input, type: stringField(input, 'subagent_type') ?? stringField(input, 'agent') }),
  subagent: (name, input) => ({ kind: 'helper', name, input, type: stringField(input, 'agent') ?? stringField(input, 'subagent_type') }),
  skill: (name, input) => ({ kind: 'skill', name, input, skill: stringField(input, 'id') ?? stringField(input, 'name') ?? stringField(input, 'skill') }),
  question: (name, input) => ({ kind: 'ask', name, input, asks: 'question', question: firstQuestionOf(input) }),
  todowrite: (name, input) => ({ kind: 'task-input', name, input }),
  todoread: (name, input) => ({ kind: 'task-input', name, input }),
  execute: (name, input) => ({ kind: 'other', name, input }),
} as const satisfies Readonly<Record<string, Reader>>;

/** A tool OpenCode names in its hook input's `tool`, which this port reads. */
export type OpenCodeToolName = keyof typeof READERS;

export function isOpenCodeToolName(name: string): name is OpenCodeToolName {
  return Object.hasOwn(READERS, name);
}

/** The OpenCode tool names this port reads, in declaration order. */
export function openCodeToolNames(): readonly OpenCodeToolName[] {
  return Object.keys(READERS).filter(isOpenCodeToolName);
}

/** The tool-call port of OpenCode on `platform`. */
export function toolCallShape(platform: HostDeps['platform']): ToolCallShape {
  return {
    normalize: (name, input) => (isOpenCodeToolName(name) ? READERS[name](name, input, platform) : { kind: 'other', name, input }),
    fileRoutes: FILE_ROUTES,
  };
}

/** OpenCode's own file read and content search, named as {@link READERS} keys them. */
const FILE_ROUTES: FileRoutes = {
  read: 'the read tool',
  search: 'the grep tool',
};

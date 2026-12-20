import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { codeFlags, commandLines, commandProblems, HELP_COMMAND, parseCommand } from './command-lines.ts';

const doc = (text: string) => ({ path: 'skills/x/SKILL.md', text });

describe('commandLines', () => {
  it('reads inline teamrig code and sh blocks, splitting chained commands, and skips output blocks and comments', () => {
    const text = [
      'Run `teamrig list --session web` first, never `git push`.',
      '```sh',
      '# a comment: teamrig nothing',
      'teamrig start --session web && teamrig inbox read',
      '```',
      '```text',
      'teamrig output that only looks like a command',
      '```',
    ].join('\n');
    assert.deepEqual(
      commandLines(doc(text)).map(({ line, text: command }) => `${line} ${command}`),
      ['1 teamrig list --session web', '4 teamrig start --session web', '4 teamrig inbox read'],
    );
  });
});

describe('parseCommand', () => {
  it('reads a three-word command before a two-word one and that before a one-word one, and drops quoted text and words after a bare --', () => {
    assert.deepEqual(parseCommand('teamrig inbox add --to web --text "say --nothing"'), { command: 'inbox add', flags: ['to', 'text'] });
    assert.deepEqual(parseCommand('teamrig github advisory collaborators --add dave --yes'), { command: 'github advisory collaborators', flags: ['add', 'yes'] });
    assert.deepEqual(parseCommand('teamrig test --what x -- npm test --watch'), { command: 'test', flags: ['what'] });
  });

  it('reads a help line as help, and names a command the CLI lacks', () => {
    assert.deepEqual(parseCommand('teamrig set --help'), { command: HELP_COMMAND, flags: [] });
    assert.equal(parseCommand('teamrig frobnicate --now'), 'no command "frobnicate"');
  });
});

describe('commandProblems', () => {
  it('passes a line whose command exists and takes each flag it passes', () => {
    assert.ok(codeFlags('set').includes('status'));
    assert.deepEqual(commandProblems([doc('`teamrig set T1 --status done`')]), []);
  });

  it('names the file and line of a missing command and of a flag its command does not take', () => {
    assert.deepEqual(commandProblems([doc('Then `teamrig frobnicate`.\nAnd `teamrig set T1 --colour red`.')]), [
      'skills/x/SKILL.md:1 teamrig frobnicate: no command "frobnicate"',
      'skills/x/SKILL.md:2 teamrig set T1 --colour red: teamrig set takes no --colour',
    ]);
  });
});

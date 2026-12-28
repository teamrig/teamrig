import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { findGitInvocations, type ConfigValue, type GitConfigReader } from './invocations.ts';
import { parsePush, type PushCommand } from './push.ts';
import type { ShellWord } from './tokenizer.ts';

/** Git config with every key unset. */
const unset: GitConfigReader = { config: (_dir: string, _key: string): ConfigValue => ({ kind: 'unset' }) };

/** The one push `command` runs. */
function pushOf(command: string): PushCommand {
  const found = findGitInvocations(command, { cwd: resolve('/work/app'), home: '/u', dialect: 'bash', git: unset });
  const [push, ...more] = found.invocations.map(parsePush).filter((read) => read !== undefined);
  assert.ok(push !== undefined && more.length === 0, `one push in: ${command}`);
  return push;
}

const show = (word: ShellWord): string => (word.dynamic ? `~${word.text}` : word.text);

/** What the options of the push say it sends, the fields that stand at their empty value left out. */
function sends(command: string): Readonly<Record<string, unknown>> {
  const { tags, followTags, recurseSubmodules, pushOptions, repo, receivePack, unsettledOptions } = pushOf(command).sends;
  return {
    ...(tags ? { tags } : {}),
    ...(followTags === undefined ? {} : { followTags }),
    ...(recurseSubmodules === undefined ? {} : { recurseSubmodules: show(recurseSubmodules) }),
    ...(pushOptions.length === 0 ? {} : { pushOptions: pushOptions.map(show) }),
    ...(repo === undefined ? {} : { repo: show(repo) }),
    ...(receivePack ? { receivePack } : {}),
    ...(unsettledOptions ? { unsettledOptions } : {}),
  };
}

function expectSends(rows: readonly (readonly [command: string, expected: Readonly<Record<string, unknown>>])[]): void {
  for (const [command, expected] of rows) {
    assert.deepEqual(sends(command), expected, command);
  }
}

describe('parsePush: what the options say the push sends', () => {
  it('keeps nothing for a push with none of them', () => {
    expectSends([
      ['git push', {}],
      ['git push -u origin feature', {}],
    ]);
  });

  it('keeps --tags and --follow-tags, the last one winning', () => {
    expectSends([
      ['git push --tags', { tags: true }],
      ['git push --no-tags', {}],
      ['git push --tags --no-tags', {}],
      ['git push --no-tags origin --tags', { tags: true }],
      ['git push --follow-tags', { followTags: true }],
      ['git push --no-follow-tags', { followTags: false }],
      ['git push --follow-tags --no-follow-tags', { followTags: false }],
      ['git push --no-follow-tags --follow-tags', { followTags: true }],
    ]);
  });

  it('keeps the value of --recurse-submodules', () => {
    expectSends([
      ['git push --recurse-submodules=on-demand origin feature', { recurseSubmodules: 'on-demand' }],
      ['git push --no-recurse-submodules', { recurseSubmodules: 'no' }],
      ['git push --recurse-submodules=check --no-recurse-submodules', { recurseSubmodules: 'no' }],
      ['git push --no-recurse-submodules --recurse-submodules=only', { recurseSubmodules: 'only' }],
    ]);
  });

  it('keeps every push option in order', () => {
    expectSends([
      ['git push -o one -otwo -qo three --push-option=four --push-option five origin feature', { pushOptions: ['one', 'two', 'three', 'four', 'five'] }],
      ['git push -qotwo origin feature', { pushOptions: ['two'] }],
      ['git push -o "two words" --push-option="k=v w"', { pushOptions: ['two words', 'k=v w'] }],
      ['git push -o one --no-push-option', {}],
      ['git push -o one --no-push-option -o two', { pushOptions: ['two'] }],
      ['git push -o', {}],
    ]);
  });

  it('keeps the last --repo', () => {
    expectSends([
      ['git push --repo=one', { repo: 'one' }],
      ['git push --repo one', { repo: 'one' }],
      ['git push --repo=one --repo two', { repo: 'two' }],
      ['git push --repo=one --no-repo', {}],
    ]);
  });

  it('says when an option names the program that takes the push', () => {
    expectSends([
      ['git push --receive-pack=x origin', { receivePack: true }],
      ['git push --exec x origin', { receivePack: true }],
      ['git push --exec=x --no-receive-pack origin', {}],
      ['git push --receive-pack=x --no-receive-pack origin', {}],
      ['git send-pack --receive-pack=x origin', { receivePack: true }],
      ['git http-push --exec=x origin', { receivePack: true }],
    ]);
  });

  it('reads an abbreviation as git does', () => {
    expectSends([
      ['git push --tag', { tags: true }],
      ['git push --follow', { followTags: true }],
      ['git push --no-follow', { followTags: false }],
      ['git push --recurse=check', { recurseSubmodules: 'check' }],
      ['git push --push-opt x', { pushOptions: ['x'] }],
      ['git push -o x --no-push', {}],
      ['git push --rep x', { repo: 'x' }],
    ]);
  });

  it('says when a word only known when the line runs may change the options', () => {
    expectSends([
      ['git push $X --tags', { tags: true, unsettledOptions: true }],
      ['git push --tags $X', { tags: true, unsettledOptions: true }],
      ['git push -o $X', { pushOptions: ['~$X'], unsettledOptions: true }],
      ['git push --repo $X', { repo: '~$X', unsettledOptions: true }],
      ['git push --push-option=$X', { unsettledOptions: true }],
      ['git push --ta*', { unsettledOptions: true }],
    ]);
  });

  it('reads nothing after -- as an option', () => {
    expectSends([
      ['git push --tags -- origin --no-tags --follow-tags -o x --repo=y', { tags: true }],
      ['git push -- origin $X', {}],
    ]);
  });

  it('leaves the remote and the refspecs where they were', () => {
    const push = pushOf('git push --tags -o one origin --push-option two feature --repo three');
    assert.deepEqual([push.remote, ...push.refspecs].map((word) => word?.text), ['origin', 'feature']);
  });

  it('keeps them for a push teamrig queue runs', () => {
    const push = 'git push --tags --no-follow-tags --recurse-submodules=check -o one --repo two origin feature';
    const expected = { tags: true, followTags: false, recurseSubmodules: 'check', pushOptions: ['one'], repo: 'two' };
    expectSends([
      [push, expected],
      [`teamrig queue --what x -- ${push}`, expected],
    ]);
  });

  it('keeps nothing for the pushes that are not git push', () => {
    expectSends([
      ['git send-pack --all origin', {}],
      ['git http-push origin feature', {}],
      ['git subtree push --prefix=lib origin feature', {}],
    ]);
  });
});

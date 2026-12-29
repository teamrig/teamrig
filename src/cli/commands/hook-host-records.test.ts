import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { HOST_PANES_FILE, HOST_PANES_LOCK, HOST_TOKENS, HOST_TOKENS_LOCK, KIT_SECRET_ENTRIES } from '../../core/home.ts';
import { APP, bash, CliHarness, decisionOf, KIT, reasonOf, TEAM, USER_HOME, type CliResult } from '../../testing/cli-harness.ts';

/** The files a session in an outside terminal host is found and woken by: no session writes them, none reads a token. */

const HOME = resolve(USER_HOME);
const STATE = join(KIT, 'teams', 'app', 'state');
const OTHER_STATE = join(KIT, 'teams', 'site', 'state');
const FILE_TOOLS = ['pass-record-guard', 'install-guard', 'service-role-guard', 'secret-guard'];
const SHELL = ['push-guard', 'package-guard', 'secret-guard', 'db-write-guard', 'exec-guard', 'pass-record-guard', 'install-guard', 'service-role-guard'];

const slashed = (path: string): string => path.replaceAll('\\', '/');
const fileTool = (tool_name: string, tool_input: Readonly<Record<string, string>>, cwd = APP): string => JSON.stringify({ tool_name, tool_input, cwd });
const write = (file_path: string, cwd?: string): string => fileTool('Write', { file_path, content: '{}' }, cwd);
const edit = (file_path: string): string => fileTool('Edit', { file_path, old_string: '{', new_string: '{ ' });
const powershell = (command: string): string => fileTool('PowerShell', { command });

function run(kit: CliHarness, guards: readonly string[], stdin: string): Promise<CliResult> {
  // The paths are joined on this host, so the guards read them as this host's.
  return kit.run(['hook', 'guards', ...guards], { stdin, userHome: HOME, env: { TEAMRIG_SESSION: 'alpha' }, platform: process.platform });
}

/** `teamrig view` of `path`, with a token in the file where it looks: on Windows it puts a path with no drive on one. */
async function viewOf(kit: CliHarness, path: string): Promise<CliResult> {
  await kit.files.write(resolve(path), 'wake-alpha');
  return kit.run(['view', path], { userHome: HOME, platform: process.platform });
}

/** A kit with a second team, whose folder the guards list. */
async function twoTeams(config: Readonly<Record<string, unknown>> = TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.files.write(join(KIT, 'teams', 'site', 'config.json'), JSON.stringify(TEAM));
  return kit;
}

describe("a session's write of a team's record of host panes", () => {
  it('is refused by a file tool, in the own team and another, the lock too', async () => {
    const kit = await twoTeams();
    for (const path of [join(STATE, HOST_PANES_FILE), join(STATE, HOST_PANES_LOCK), join(OTHER_STATE, HOST_PANES_FILE)]) {
      for (const stdin of [write(path), edit(path)]) {
        assert.equal(decisionOf(await run(kit, FILE_TOOLS, stdin)), 'deny', stdin);
      }
    }
    assert.equal(decisionOf(await run(kit, FILE_TOOLS, write(HOST_PANES_FILE, STATE))), 'deny', 'from the state folder');
  });

  it('is refused on a shell line, by its path, from the folder a cd names and by a pattern', async () => {
    const kit = await twoTeams();
    const [own, other] = [slashed(STATE), slashed(OTHER_STATE)];
    for (const stdin of [
      bash(`echo {} > ${own}/${HOST_PANES_FILE}`),
      bash(`rm ${other}/${HOST_PANES_FILE}`),
      bash(`cd ${own} && cp /w/x ${HOST_PANES_FILE}`),
      bash(`rm ${own}/host-p*`),
      bash(`touch ${own}/${HOST_PANES_LOCK}`),
      powershell(`Set-Content -Path '${join(STATE, HOST_PANES_FILE)}' -Value '{}'`),
    ]) {
      const result = await run(kit, SHELL, stdin);
      assert.equal(decisionOf(result), 'deny', stdin);
      assert.match(reasonOf(result) ?? '', /host pane/, stdin);
    }
  });

  it('is refused where the config moves the state folder, on a shell line for the own team and by a file tool for any', async () => {
    const moved = join(HOME, 'moved', 'state');
    const kit = await twoTeams({ ...TEAM, paths: { state: moved } });
    assert.equal(decisionOf(await run(kit, FILE_TOOLS, write(join(moved, HOST_PANES_FILE)))), 'deny');
    assert.equal(decisionOf(await run(kit, SHELL, bash(`echo {} > ${slashed(moved)}/${HOST_PANES_FILE}`))), 'deny');
    const elsewhere = join(HOME, 'elsewhere', 'state');
    await kit.files.write(join(KIT, 'teams', 'site', 'config.json'), JSON.stringify({ ...TEAM, paths: { state: elsewhere } }));
    assert.equal(decisionOf(await run(kit, FILE_TOOLS, write(join(elsewhere, HOST_PANES_FILE)))), 'deny');
  });

  it('leaves the read tool and another file beside it open', async () => {
    const kit = await twoTeams();
    const read = fileTool('Read', { file_path: join(STATE, HOST_PANES_FILE) });
    assert.equal(decisionOf(await run(kit, ['install-guard', 'secret-guard'], read)), undefined);
    assert.equal(decisionOf(await run(kit, FILE_TOOLS, write(join(STATE, 'host-panes-notes.md')))), undefined);
    assert.equal(decisionOf(await run(kit, SHELL, bash('cat src/open/host-panes.ts'))), undefined);
  });
});

describe('the file of wake tokens', () => {
  const tokens = join(KIT, HOST_TOKENS);

  it("refuses a session's write, by a file tool or a shell line, the lock too, and offers no way to read it", async () => {
    const kit = await twoTeams();
    for (const stdin of [write(tokens), edit(tokens), write(join(KIT, HOST_TOKENS_LOCK))]) {
      const result = await run(kit, ['install-guard'], stdin);
      assert.equal(decisionOf(result), 'deny', stdin);
      assert.match(reasonOf(result) ?? '', /wake tokens/);
      assert.doesNotMatch(reasonOf(result) ?? '', /Read it with/);
    }
    for (const line of [`echo {} > ${slashed(tokens)}`, `cd ${slashed(KIT)} && rm ${HOST_TOKENS}`, `rm ${slashed(KIT)}/host-t*`]) {
      assert.equal(decisionOf(await run(kit, SHELL, bash(line))), 'deny', line);
    }
  });

  it("refuses a session's read, by the read tool or a shell line, and `teamrig view` shows none of it", async () => {
    const kit = await twoTeams();
    await kit.files.write(tokens, 'wake-alpha');
    assert.equal(decisionOf(await run(kit, ['secret-guard'], fileTool('Read', { file_path: tokens }))), 'deny');
    assert.equal(decisionOf(await run(kit, ['secret-guard'], bash(`cat ${slashed(tokens)}`))), 'deny');
    const view = await viewOf(kit, tokens);
    assert.notEqual(view.code, 0);
    assert.match(view.stdout.join('\n'), /^REFUSED teamrig secret guard: /);
    assert.doesNotMatch([...view.stdout, ...view.stderr].join('\n'), /wake-alpha/);
  });

  it('is refused where TEAMRIG_HOME moves the kit home', async () => {
    const kit = new CliHarness();
    const home = join(HOME, 'other-kit');
    const options = { userHome: HOME, env: { TEAMRIG_HOME: home }, platform: process.platform };
    const moved = join(home, HOST_TOKENS);
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...options, stdin: fileTool('Read', { file_path: moved }) })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'install-guard'], { ...options, stdin: write(moved) })), 'deny');
  });
});

/** The names a write of `name` gives its temporary copy, this teamrig's and an older one's. */
const copiesOf = (name: string): readonly string[] => [`${name}.77.1.tmp`, `${name}.77.tmp`];

describe("a secret file of the kit home and its temporary copy, which the guards hold as the file", () => {
  const names = KIT_SECRET_ENTRIES.flatMap((name) => [name, ...copiesOf(name)]);

  it("refuses a session's read, by the read tool, a search or a shell line, and `teamrig view` shows none of it", async () => {
    const kit = await twoTeams();
    for (const name of names) {
      const path = join(KIT, name);
      await kit.files.write(path, 'wake-alpha');
      const search = fileTool('Grep', { pattern: 'a', path: KIT, glob: name, output_mode: 'content' });
      for (const stdin of [fileTool('Read', { file_path: path }), search, bash(`cat ${slashed(path)}`), bash(`cd ${slashed(KIT)} && cat ${name}`)]) {
        assert.equal(decisionOf(await run(kit, ['secret-guard'], stdin)), 'deny', stdin);
      }
      const view = await viewOf(kit, path);
      assert.match(view.stdout.join('\n'), /^REFUSED teamrig secret guard: /, name);
      assert.doesNotMatch([...view.stdout, ...view.stderr].join('\n'), /wake-alpha/, name);
    }
  });

  it("refuses a session's write, by a file tool or a shell line", async () => {
    const kit = await twoTeams();
    for (const name of names) {
      const path = join(KIT, name);
      for (const stdin of [write(path), edit(path)]) {
        assert.equal(decisionOf(await run(kit, FILE_TOOLS, stdin)), 'deny', stdin);
      }
      for (const line of [`echo {} > ${slashed(path)}`, `cd ${slashed(KIT)} && rm ${name}`]) {
        assert.equal(decisionOf(await run(kit, ['install-guard'], bash(line))), 'deny', line);
      }
    }
  });

  it('refuses a word whose wildcard reaches the copy', async () => {
    const kit = await twoTeams();
    for (const word of [`${HOST_TOKENS}.7*`, `${HOST_TOKENS}.*`, '*.tmp']) {
      assert.equal(decisionOf(await run(kit, ['secret-guard'], bash(`cat ${slashed(KIT)}/${word}`))), 'deny', word);
      assert.equal(decisionOf(await run(kit, ['install-guard'], bash(`rm ${slashed(KIT)}/${word}`))), 'deny', word);
    }
  });

  it('is refused where TEAMRIG_HOME moves the kit home', async () => {
    const kit = new CliHarness();
    const home = join(HOME, 'other-kit');
    const options = { userHome: HOME, env: { TEAMRIG_HOME: home }, platform: process.platform };
    for (const name of names) {
      const path = join(home, name);
      assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...options, stdin: fileTool('Read', { file_path: path }) })), 'deny', name);
      assert.equal(decisionOf(await kit.run(['hook', 'install-guard'], { ...options, stdin: write(path) })), 'deny', name);
    }
  });

  it('leaves the temporary copy of another file open', async () => {
    const kit = await twoTeams();
    const other = join(KIT, 'notes.json.77.1.tmp');
    for (const stdin of [fileTool('Read', { file_path: other }), write(other)]) {
      assert.equal(decisionOf(await run(kit, FILE_TOOLS, stdin)), undefined, stdin);
    }
    for (const line of [`cat ${slashed(other)}`, `rm ${slashed(other)}`]) {
      assert.equal(decisionOf(await run(kit, SHELL, bash(line))), undefined, line);
    }
  });
});

describe('the files teamrig makes beside the record of host panes and the locks', () => {
  const beside = [HOST_PANES_FILE, HOST_PANES_LOCK, `${HOST_PANES_LOCK}.takeover`].flatMap((name) => [name, ...copiesOf(name)]);

  it("are refused to a session's write, by a file tool or a shell line, and a read tool stays open", async () => {
    const kit = await twoTeams();
    for (const path of beside.map((name) => join(OTHER_STATE, name))) {
      assert.equal(decisionOf(await run(kit, FILE_TOOLS, write(path))), 'deny', path);
      assert.equal(decisionOf(await run(kit, SHELL, bash(`rm ${slashed(path)}`))), 'deny', path);
      assert.equal(decisionOf(await run(kit, ['install-guard', 'secret-guard'], fileTool('Read', { file_path: path }))), undefined, path);
    }
    for (const path of [`${HOST_TOKENS_LOCK}.takeover`, ...copiesOf(HOST_TOKENS_LOCK)].map((name) => join(KIT, name))) {
      assert.equal(decisionOf(await run(kit, FILE_TOOLS, write(path))), 'deny', path);
    }
  });

  it("are refused on a shell line where the own team's config moves the state folder", async () => {
    const moved = join(HOME, 'moved', 'state');
    const kit = await twoTeams({ ...TEAM, paths: { state: moved } });
    for (const name of beside) {
      assert.equal(decisionOf(await run(kit, SHELL, bash(`rm ${slashed(moved)}/${name}`))), 'deny', name);
    }
  });
});

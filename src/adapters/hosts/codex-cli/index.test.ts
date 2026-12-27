import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { API_VERSION, apiVersionNotice, featuresOf, hostAdapterProblems, hostDeclarationProblems, isUnsupported } from '../../../plugin-api/index.ts';
import { hostDeps } from '../../../testing/adapter-deps.ts';
import { declaration } from './declaration.ts';
import adapter from './index.ts';

describe('the Codex CLI adapter', () => {
  it('declares a host built for the plugin API of this teamrig', () => {
    assert.deepEqual(hostDeclarationProblems(declaration), []);
    assert.equal(declaration.id, 'codex-cli');
    assert.equal(declaration.name, 'Codex CLI');
    assert.equal(apiVersionNotice(declaration.apiVersion, API_VERSION), undefined);
  });

  it("Codex runs a hook's line under a shell, so the session's process is the host program above that shell (T6195)", () => {
    const { hooks } = adapter.create(hostDeps());
    assert.ok(!isUnsupported(hooks));
    assert.equal(hooks.hookParent, 'shell');
  });

  it("tells an agent's run by the conversation id Codex sets for its shell tool", () => {
    assert.deepEqual(declaration.sessionVariables, { marks: ['CODEX_THREAD_ID'], identity: [] });
  });

  it('declares its instruction files at any depth and its project folder anywhere as the repository paths that change a session, its paths port unbuilt (T3448)', () => {
    assert.deepEqual(declaration.repoGlobs, ['AGENTS.md', 'AGENTS.override.md', '**/.codex/**']);
  });

  it('claims the rows its built ports serve, a proof only on the six the live Windows run proved (T5559)', () => {
    const claimed = (kind: string): readonly string[] => featuresOf('host').filter((row) => declaration.manifest[row.id].kind === kind).map((row) => row.id);
    assert.deepEqual(claimed('supported'), [
      'rules.session-start',
      'rules.case-records',
      'inbox.prompt-line',
      'context.compact-hold',
      'context.size',
      'hooks.pretool-guard',
      'hooks.file-guard',
      'hooks.ask-refuse',
      'hooks.permission-refuse',
      'hooks.prompt-secret',
      'hooks.sandbox-writer',
      'permissions.allow-sync',
      'helpers.start-rules',
      'plugin.hooks-file',
      'plugin.sign-in',
      'budget.usage',
      'os.windows-sessions',
      'os.windows-hooks',
      'os.linux',
    ]);
    assert.deepEqual(claimed('partial'), ['rules.instruction-files', 'rules.start-size', 'context.refresh', 'hooks.exec-review', 'hooks.readonly-allow', 'hooks.output-redact', 'hooks.tool-failure', 'permissions.deny-lines', 'sessions.open', 'sessions.resume', 'sessions.identity', 'sessions.wake', 'sessions.turn-end', 'sessions.process', 'tabs.memory', 'skills.plugin', 'budget.transcripts']);
    assert.deepEqual(
      featuresOf('host').flatMap((row) => {
        const support = declaration.manifest[row.id];
        return support.kind === 'unsupported' ? [] : support.proofs.map((proof) => ({ row: row.id, ...proof }));
      }),
      ['rules.session-start', 'inbox.prompt-line', 'hooks.pretool-guard', 'hooks.file-guard', 'plugin.hooks-file', 'os.windows-hooks'].map((row) => ({
        row,
        os: 'windows',
        toolVersion: '0.171.0-alpha.13',
        date: '2026-11-24',
        evidence: `proofs/codex-cli.md#${row.replaceAll('.', '')}`,
      })),
    );
  });

  it("enters through defineHost with that declaration, and names every host port unsupported but its hooks, tools, rollout reader, rollout files, usage meter, secret files, permission rules, session launcher, models, steps, the person's hooks file, skills folder and sign-in", () => {
    assert.equal(adapter.declaration, declaration);
    assert.deepEqual(hostAdapterProblems(adapter), []);
    const ports = adapter.create(hostDeps());
    assert.deepEqual(Object.keys(ports), ['hooks', 'toolCall', 'transcripts', 'transcriptFiles', 'usage', 'statusLine', 'paths', 'secrets', 'permissions', 'plugin', 'launcher', 'models', 'steps', 'userHooks', 'pluginSkills', 'moveFiles', 'account']);
    assert.deepEqual(
      Object.entries(ports)
        .filter(([, port]) => !isUnsupported(port))
        .map(([name]) => name),
      ['hooks', 'toolCall', 'transcripts', 'transcriptFiles', 'usage', 'secrets', 'permissions', 'launcher', 'models', 'steps', 'userHooks', 'pluginSkills', 'account'],
    );
  });

  it("finds the person's hooks file from the environment and platform it is handed", () => {
    const { userHooks } = adapter.create(hostDeps({ env: { CODEX_HOME: 'D:\\agents\\codex' }, platform: 'win32' }));
    assert.ok(!isUnsupported(userHooks));
    assert.equal(userHooks.file('D:\\home\\ada'), 'D:\\agents\\codex\\hooks.json');
  });

  it("reads a hook's tool call through its own tools on the platform it is handed", () => {
    const { hooks } = adapter.create(hostDeps({ platform: 'win32' }));
    assert.ok(!isUnsupported(hooks));
    const event = hooks.parse(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'Get-ChildItem' } }));
    assert.equal(event?.call?.kind, 'shell');
    assert.equal(event?.call?.kind === 'shell' ? event.call.dialect : undefined, 'powershell');
  });

  it("names Codex's secret files from the environment and platform it is handed", () => {
    const { secrets } = adapter.create(hostDeps({ env: { CODEX_HOME: 'C:\\agents\\codex' }, platform: 'win32' }));
    assert.ok(!isUnsupported(secrets));
    const files = secrets.secretFiles();
    assert.ok(files.includes('~/.codex/auth.json'));
    assert.ok(files.includes('C:/agents/codex/auth.json'));
  });
});

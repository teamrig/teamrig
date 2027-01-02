import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installRouteProblems, isUnsupported, portFeatureProblems, unsupported, type HostDeps, type ProgramRunner } from '../plugin-api/index.ts';
import { HOST_PORT_NAMES } from '../ports/host/index.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { hostDeclarationData } from '../testing/manifests.ts';
import { DEFAULT_HOST, HOST_ADAPTERS } from './adapters.ts';
import { loadHostPorts, loadRunningHost, loadShippedHosts } from './host-ports.ts';
import { loadHost, type ModuleImporter } from './loader.ts';

const run: ProgramRunner = () => Promise.reject(new Error('no program runs here'));

/** Every host port named and none filled: the least an adapter may build. */
function everyPortUnsupported(): Record<string, unknown> {
  return Object.fromEntries(HOST_PORT_NAMES.map((name) => [name, unsupported(`this host has no ${name}`)]));
}

/** An importer serving a host entry whose `create` builds `ports`, whatever they are. */
function building(ports: unknown): ModuleImporter {
  return () => Promise.resolve({ default: { declaration: hostDeclarationData({ id: DEFAULT_HOST }), create: () => ports } });
}

describe('loadHostPorts', () => {
  it('gives the shipped host adapter a filled transcript reader, usage meter, status line, permissions, plugin store, models and steps', async () => {
    const ports = (await loadHostPorts(run))({ env: {}, platform: 'linux' });
    assert.deepEqual(Object.keys(ports), ['hooks', 'toolCall', 'transcripts', 'transcriptFiles', 'usage', 'statusLine', 'paths', 'secrets', 'permissions', 'plugin', 'launcher', 'models', 'steps', 'userHooks', 'pluginSkills', 'moveFiles']);
    assert.equal(isUnsupported(ports.models), false);
    assert.equal(isUnsupported(ports.steps), false);
    assert.equal(isUnsupported(ports.plugin), false);
    assert.equal(isUnsupported(ports.transcripts), false);
    assert.equal(isUnsupported(ports.usage), false);
    assert.equal(isUnsupported(ports.statusLine), false);
    assert.equal(isUnsupported(ports.permissions), false);
  });

  it('hands the adapter what each run sees, with the one runner of the process', async () => {
    const built: HostDeps[] = [];
    const entry = {
      declaration: hostDeclarationData({ id: DEFAULT_HOST }),
      create: (deps: HostDeps) => {
        built.push(deps);
        return everyPortUnsupported();
      },
    };
    const importer: ModuleImporter = () => Promise.resolve({ default: entry });
    const source = await loadHostPorts(run, importer);
    assert.deepEqual(built, [], 'loading builds no port');
    const ports = source({ env: { RUN: 'one' }, platform: 'darwin' });
    source({ env: { RUN: 'two' }, platform: 'win32' });
    assert.deepEqual(ports, everyPortUnsupported());
    assert.deepEqual(built, [
      { env: { RUN: 'one' }, platform: 'darwin', run },
      { env: { RUN: 'two' }, platform: 'win32', run },
    ]);
  });

  it('throws every reason an adapter was refused for', async () => {
    const missing: ModuleImporter = (specifier) => Promise.reject(new Error(`Cannot find module ${specifier}`));
    await assert.rejects(loadHostPorts(run, missing), {
      message: `the host adapter ${DEFAULT_HOST} did not load: its index.ts did not load: Cannot find module ../adapters/hosts/${DEFAULT_HOST}/index.ts`,
    });
    const undefinedEntry: ModuleImporter = () => Promise.resolve({ default: {} });
    await assert.rejects(loadHostPorts(run, undefinedEntry), { message: /did not load: its entry is not made by defineHost/ });
  });

  it("loads no host that declares no mark of an agent's run, and says what to declare", async () => {
    const declaration = hostDeclarationData({ id: DEFAULT_HOST, sessionVariables: { marks: [], identity: [] } });
    const markless: ModuleImporter = () => Promise.resolve({ default: { declaration, create: () => everyPortUnsupported() } });
    const refusal = /^the host adapter claude-code did not load: it declares no mark of an agent's run: sessionVariables\.marks must name an environment variable /;
    await assert.rejects(loadHostPorts(run, markless), { message: refusal });
    await assert.rejects(loadShippedHosts(run, markless), { message: refusal });
  });

  it('refuses what an adapter built when a port is left unnamed, naming each one', async () => {
    const source = await loadHostPorts(run, building({}));
    assert.throws(() => source({ env: {}, platform: 'linux' }), {
      message: `the host adapter ${DEFAULT_HOST} cannot be used: ${HOST_PORT_NAMES.map((name) => `it builds no ${name} port: a port its tool cannot fill is an unsupported(reason)`).join('; ')}`,
    });
  });

  it('refuses a port that is not an object, and takes the others', async () => {
    const source = await loadHostPorts(run, building({ ...everyPortUnsupported(), hooks: 'yes' }));
    assert.throws(() => source({ env: {}, platform: 'linux' }), {
      message: `the host adapter ${DEFAULT_HOST} cannot be used: it builds no hooks port: a port its tool cannot fill is an unsupported(reason)`,
    });
  });

  it('refuses an adapter whose create builds nothing', async () => {
    const source = await loadHostPorts(run, building(undefined));
    assert.throws(() => source({ env: {}, platform: 'linux' }), { message: `the host adapter ${DEFAULT_HOST} cannot be used: its create function built no ports` });
  });
});

describe('loadRunningHost', () => {
  it('loads only the host teamrig runs in, its id and the name its declaration gives beside the way to build its ports (T6808)', async () => {
    const asked: string[] = [];
    const importer: ModuleImporter = (specifier) => {
      asked.push(specifier);
      return Promise.resolve({ default: { declaration: hostDeclarationData({ id: DEFAULT_HOST, name: 'Standin Host' }), create: () => everyPortUnsupported() } });
    };
    const running = await loadRunningHost(run, importer);
    assert.deepEqual(asked, [`../adapters/hosts/${DEFAULT_HOST}/index.ts`]);
    assert.deepEqual([running.id, running.name], [DEFAULT_HOST, 'Standin Host']);
    assert.deepEqual(running.ports({ env: {}, platform: 'linux' }), everyPortUnsupported());
  });

  it('names the running host as loadShippedHosts names it', async () => {
    const running = await loadRunningHost(run);
    const shipped = await loadShippedHosts(run);
    assert.equal(running.name, shipped[DEFAULT_HOST]?.name);
    assert.equal(isUnsupported(running.ports({ env: {}, platform: 'linux' }).statusLine), false);
  });

  it('throws every reason the running adapter was refused for', async () => {
    const missing: ModuleImporter = (specifier) => Promise.reject(new Error(`Cannot find module ${specifier}`));
    await assert.rejects(loadRunningHost(run, missing), { message: new RegExp(`^the host adapter ${DEFAULT_HOST} did not load: `) });
  });
});

describe('loadShippedHosts', () => {
  it('gives the way to build the ports of every host adapter teamrig ships with, the one it runs in among them', async () => {
    const asked: string[] = [];
    const importer: ModuleImporter = (specifier) => {
      asked.push(specifier);
      const id = specifier.split('/').at(-2) ?? '';
      return Promise.resolve({ default: { declaration: hostDeclarationData({ id }), create: () => ({ ...everyPortUnsupported(), paths: unsupported(`${id} tells no folder`) }) } });
    };
    const sources = Object.fromEntries(Object.entries(await loadShippedHosts(run, importer)).map(([id, shipped]) => [id, shipped.ports]));
    const ids = Object.keys(HOST_ADAPTERS);
    assert.equal(ids.includes(DEFAULT_HOST), true);
    assert.deepEqual(asked, ids.map((id) => `../adapters/hosts/${id}/index.ts`));
    assert.deepEqual(Object.keys(sources), ids);
    assert.deepEqual(
      Object.values(sources).map((source) => source({ env: {}, platform: 'linux' }).paths),
      ids.map((id) => unsupported(`${id} tells no folder`)),
    );
  });

  it('loads the shipped adapters as they are, each with its secret files', async () => {
    const sources = Object.values(await loadShippedHosts(run)).map((shipped) => shipped.ports);
    assert.equal(sources.length, Object.keys(HOST_ADAPTERS).length);
    assert.deepEqual(sources.map((source) => isUnsupported(source({ env: {}, platform: 'linux' }).secrets)), sources.map(() => false));
  });

  it('gives each shipped adapter that starts sessions a program name to tell its tab shell by (T5010)', async () => {
    for (const [id, shipped] of Object.entries(await loadShippedHosts(run))) {
      for (const platform of ['win32', 'linux', 'darwin'] as const) {
        const { launcher } = shipped.ports({ env: {}, platform });
        if (!isUnsupported(launcher)) {
          assert.notEqual(launcher.program.trim(), '', `${id} on ${platform}: an empty program would name no tab shell`);
        }
      }
    }
  });

  it("gives each shipped host the session variables its declaration names, its ports built or not (T5188)", async () => {
    const sessionVariables = { marks: ['STANDIN_AGENT'], identity: ['STANDIN_SESSION'] };
    const importer: ModuleImporter = (specifier) => {
      const id = specifier.split('/').at(-2) ?? '';
      return Promise.resolve({ default: { declaration: hostDeclarationData({ id, sessionVariables }), create: () => everyPortUnsupported() } });
    };
    const shipped = await loadShippedHosts(run, importer);
    assert.deepEqual(Object.values(shipped).map((host) => host.sessionVariables), Object.keys(HOST_ADAPTERS).map(() => sessionVariables));
    const real = await loadShippedHosts(run);
    for (const id of Object.keys(HOST_ADAPTERS)) {
      const load = await loadHost(id);
      assert.ok(load.kind !== 'refused', `the shipped host adapter ${id} did not load`);
      assert.deepEqual(real[id]?.sessionVariables, load.value.declaration.sessionVariables, id);
    }
  });

  it('gives each shipped host the repository globs its declaration names, its paths port built or not (T3448)', async () => {
    const repoGlobs = ['STANDIN.md', '**/.standin/**'];
    const importer: ModuleImporter = (specifier) => {
      const id = specifier.split('/').at(-2) ?? '';
      return Promise.resolve({ default: { declaration: hostDeclarationData({ id, repoGlobs }), create: () => everyPortUnsupported() } });
    };
    const shipped = await loadShippedHosts(run, importer);
    assert.deepEqual(Object.values(shipped).map((host) => host.repoGlobs), Object.keys(HOST_ADAPTERS).map(() => repoGlobs));
    const real = await loadShippedHosts(run);
    for (const id of Object.keys(HOST_ADAPTERS)) {
      const load = await loadHost(id);
      assert.ok(load.kind !== 'refused', `the shipped host adapter ${id} did not load`);
      assert.deepEqual(real[id]?.repoGlobs, load.value.declaration.repoGlobs, id);
    }
  });

  it('gives each shipped host the links its declaration names as its own, and no such field when it names none (T7901)', async () => {
    const ownLinks = ['https://standin.example/cli'];
    const importerOf = (over: Readonly<Record<string, unknown>>): ModuleImporter => (specifier) => {
      const id = specifier.split('/').at(-2) ?? '';
      return Promise.resolve({ default: { declaration: hostDeclarationData({ id, ...over }), create: () => everyPortUnsupported() } });
    };
    const declared = await loadShippedHosts(run, importerOf({ ownLinks }));
    assert.deepEqual(Object.values(declared).map((host) => host.ownLinks), Object.keys(HOST_ADAPTERS).map(() => ownLinks));
    const undeclared = await loadShippedHosts(run, importerOf({}));
    assert.ok(Object.values(undeclared).every((host) => !('ownLinks' in host)));
  });

  it('gives each shipped host the name its declaration names, its launcher built or not (T6154)', async () => {
    const importer: ModuleImporter = (specifier) => {
      const id = specifier.split('/').at(-2) ?? '';
      return Promise.resolve({ default: { declaration: hostDeclarationData({ id, name: `Standin ${id}` }), create: () => everyPortUnsupported() } });
    };
    const shipped = await loadShippedHosts(run, importer);
    assert.deepEqual(Object.values(shipped).map((host) => host.name), Object.keys(HOST_ADAPTERS).map((id) => `Standin ${id}`));
    const real = await loadShippedHosts(run);
    for (const id of Object.keys(HOST_ADAPTERS)) {
      const load = await loadHost(id);
      assert.ok(load.kind !== 'refused', `the shipped host adapter ${id} did not load`);
      assert.equal(real[id]?.name, load.value.declaration.name, id);
    }
  });

  it('gives no shipped host a built port whose every row its manifest says unsupported (T5559)', async () => {
    for (const id of Object.keys(HOST_ADAPTERS)) {
      const load = await loadHost(id);
      assert.ok(load.kind !== 'refused', `the shipped host adapter ${id} did not load`);
      assert.deepEqual(portFeatureProblems(load.value.declaration.manifest, load.value.create(hostDeps())), [], id);
    }
  });

  it('gives every shipped host an install route: a built plugin port or a built userHooks port (T5638)', async () => {
    for (const id of Object.keys(HOST_ADAPTERS)) {
      const load = await loadHost(id);
      assert.ok(load.kind !== 'refused', `the shipped host adapter ${id} did not load`);
      assert.deepEqual(installRouteProblems(load.value.create(hostDeps())), [], id);
    }
  });

  it('throws when one of them does not load, as the running one does: none is left out in silence', async () => {
    const missing: ModuleImporter = (specifier) => Promise.reject(new Error(`Cannot find module ${specifier}`));
    await assert.rejects(loadShippedHosts(run, missing), { message: /^the host adapter [a-z-]+ did not load: its index\.ts did not load: Cannot find module / });
  });
});

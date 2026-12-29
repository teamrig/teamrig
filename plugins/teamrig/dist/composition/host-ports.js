import { isRecord } from "../core/guards.js";
import { HOST_PORT_NAMES } from "../ports/host/index.js";
import { DEFAULT_HOST, HOST_ADAPTERS } from "./adapters.js";
import { importModule, loadHost } from "./loader.js";
/** How long one program a host port runs may take: the limit the process's other system queries run under. */
export const HOST_PROGRAM_TIMEOUT_MS = 30_000;
/**
 * What stops `built` from being every host port; empty when it is. An adapter's `create` is typed, but the type
 * holds only an adapter compiled against this release's ports, so what it built is read as a value.
 */
function portProblems(built) {
    if (!isRecord(built))
        return ['its create function built no ports'];
    return HOST_PORT_NAMES.filter((name) => !isRecord(built[name])).map((name) => `it builds no ${name} port: a port its tool cannot fill is an unsupported(reason)`);
}
/** The ports `adapter` builds from `deps`; one that leaves a port unnamed throws every reason, as a refused load does. */
function build(adapter, id, deps) {
    const ports = adapter.create(deps);
    const problems = portProblems(ports);
    if (problems.length > 0) {
        throw new Error(`the host adapter ${id} cannot be used: ${problems.join('; ')}`);
    }
    return ports;
}
/** Loads the host adapter `id`; a refused adapter throws every reason. */
async function adapterOf(id, importer) {
    const load = await loadHost(id, importer);
    if (load.kind === 'refused') {
        throw new Error(`the host adapter ${load.id} did not load: ${load.notices.join('; ')}`);
    }
    return load.value;
}
/** The way to build the ports of `adapter`, loaded as `id`. */
function sourceFrom(adapter, id, run) {
    return (seen) => build(adapter, id, { ...seen, run });
}
/** Loads the host adapter `id` and gives the way to build its ports; a refused adapter throws every reason. */
async function sourceOf(id, run, importer) {
    return sourceFrom(await adapterOf(id, importer), id, run);
}
/**
 * Loads the host adapter teamrig runs in, once per process, and gives the way to build its ports. A refused
 * adapter throws every reason: no command can do its work without the host, so this is a start failure, not a
 * port the core could word a refusal for.
 */
export function loadHostPorts(run, importer = importModule) {
    return sourceOf(DEFAULT_HOST, run, importer);
}
/**
 * Loads only the host adapter teamrig runs in and gives its name beside the way to build its ports: for an entry that
 * names the host in what it prints without loading every shipped adapter, as the status line's lean entry does
 * (T6808). The name is the declaration's, the one `loadShippedHosts` gives the same host. A refused adapter throws
 * every reason, as `loadHostPorts` does.
 */
export async function loadRunningHost(run, importer = importModule) {
    const adapter = await adapterOf(DEFAULT_HOST, importer);
    return { name: adapter.declaration.name, ports: sourceFrom(adapter, DEFAULT_HOST, run) };
}
/**
 * Loads every host adapter teamrig ships with (`HOST_ADAPTERS`), the one it runs in among them, and gives the way to
 * build each one's ports beside the session variables it declares, by id: for the host a run names (`--host`,
 * src/cli/host-choice.ts), and for what holds on a machine whatever host runs the session, such as the files a host
 * keeps a login in. One that does not load throws every reason, as the running one does: an answer drawn from fewer
 * hosts than ship would be a weaker one, told to nobody.
 */
export async function loadShippedHosts(run, importer = importModule) {
    const entries = await Promise.all(Object.keys(HOST_ADAPTERS).map(async (id) => {
        const adapter = await adapterOf(id, importer);
        const { name, sessionVariables, repoGlobs, ownLinks } = adapter.declaration;
        return [id, { name, ports: sourceFrom(adapter, id, run), sessionVariables, repoGlobs, ...(ownLinks === undefined ? {} : { ownLinks }) }];
    }));
    return Object.fromEntries(entries);
}

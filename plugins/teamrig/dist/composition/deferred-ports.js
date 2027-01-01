import { once } from "../core/once.js";
/**
 * Ports built only when first used (T7036). Every CLI start, each guard hook's included, runs node-main's composition
 * root; a port it builds there loads its module and that module's graph, though most runs, and every guard, never call
 * it. Each port here imports its real module only as a type, and loads it through `load` at its first call, once.
 * Only ports whose every member is async can wait for that load, so each wrapper below keeps its port's type whole.
 */
/** An async function whose real one `load` gives at the first call. */
export function deferredFunction(load) {
    const real = once(load);
    return async (...args) => (await real())(...args);
}
export function deferredHookRunner(load) {
    const real = once(load);
    return { run: async (request) => (await real()).run(request) };
}
export function deferredStepRunner(load) {
    const real = once(load);
    return { run: async (request, started) => (await real()).run(request, started) };
}
export function deferredPrivateFolder(load) {
    const real = once(load);
    return { ensure: async (path) => (await real()).ensure(path) };
}
export function deferredInstallMark(load) {
    const real = once(load);
    return {
        lift: async (paths) => (await real()).lift(paths),
        set: async (paths) => (await real()).set(paths),
    };
}
export function deferredHttpClient(load) {
    const real = once(load);
    return { send: async (request) => (await real()).send(request) };
}
export function deferredChatWebhook(load) {
    const real = once(load);
    return { post: async (url, content) => (await real()).post(url, content) };
}
export function deferredReleaseAttestations(load) {
    const real = once(load);
    return { bundlesOf: async (sha256) => (await real()).bundlesOf(sha256) };
}
export function deferredExecSpawner(load) {
    const real = once(load);
    return { run: async (ask) => (await real()).run(ask) };
}
export function deferredCheckoutProbe(load) {
    const real = once(load);
    return {
        topLevel: async (dir) => (await real()).topLevel(dir),
        head: async (dir) => (await real()).head(dir),
        changes: async (dir) => (await real()).changes(dir),
        fileSha256: async (path) => (await real()).fileSha256(path),
    };
}
export function deferredRuntimeProbe(load) {
    const real = once(load);
    return {
        path: async () => (await real()).path(),
        current: async () => (await real()).current(),
    };
}
/** The pinned terminal programs' stage and run, both from the one load. */
export function deferredTerminalPrograms(load) {
    const real = once(load);
    return {
        stage: deferredFunction(async () => (await real()).stage),
        run: deferredFunction(async () => (await real()).run),
    };
}
/** The owner's terminal host pins: their four operations, all from the one load. */
export function deferredTerminalHosts(load) {
    const real = once(load);
    return {
        found: deferredFunction(async () => (await real()).found),
        pinned: deferredFunction(async () => (await real()).pinned),
        serves: deferredFunction(async () => (await real()).serves),
        prune: deferredFunction(async () => (await real()).prune),
    };
}
/** Each adapter `id` names, built by the real adapters at its first call; its id is known before. */
export function deferredOwnerProof(load) {
    const adapters = once(load);
    return (id) => {
        const real = once(async () => (await adapters())(id));
        return {
            id,
            readiness: async () => (await real()).readiness(),
            enrol: async (keyId) => (await real()).enrol(keyId),
            sign: async (keyId, digestHex) => (await real()).sign(keyId, digestHex),
        };
    };
}

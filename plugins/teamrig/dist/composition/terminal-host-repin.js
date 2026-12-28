import { readdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readBundleFile } from "../adapters/terminals/protocol/bundle-files.js";
import { bundleStage } from "../adapters/terminals/protocol/bundle-stage.js";
import { readBundle } from "../adapters/terminals/protocol/bundle.js";
import { MANIFEST_BYTES_CAP } from "../adapters/terminals/protocol/manifest.js";
import { PROTOCOL_OUTPUT_CAP_BYTES, PROTOCOL_TIME_LIMIT_MS, sha256Of } from "../adapters/terminals/protocol/spawn.js";
import { privateStage } from "../adapters/terminals/protocol/stage.js";
import { speaksOurMajor } from "../adapters/terminals/protocol/wire.js";
import { errorMessage, errorCode } from "../core/guards.js";
import { nodeProgramRunner } from "../core/program-runner.js";
import { keptManifest } from "./terminal-host-pins.js";
import { hostCapabilities } from "./terminal-host-run.js";
/** A copy's folder, or the manifest kept beside it; a file of any other name in the folder is not teamrig's to remove. */
const COPY = /^([0-9a-f]{64})(?:\.json)?$/;
function versionOf(pin, manifest) {
    return manifest === undefined ? { pin } : { pin, version: manifest.version, files: manifest.files };
}
function refused(why) {
    return { kind: 'refused', why };
}
function bundleVersion(pin, reading) {
    switch (reading.kind) {
        case 'bundle':
            return { kind: 'found', version: versionOf(pin, reading.bundle.manifest) };
        case 'files-changed':
            return refused(`its files do not match its manifest (${reading.paths.join(', ')})`);
        case 'manifest-changed':
            return refused('its manifest changed while teamrig read it');
        case 'refused':
            return refused(reading.why);
    }
}
async function foundVersion(pin, read, readFile, platform) {
    if ('path' in pin) {
        const bytes = await readFile(pin.path);
        return bytes === undefined ? refused(`${pin.path} is not there`) : { kind: 'found', version: { pin: { ...pin, sha256: sha256Of(bytes) } } };
    }
    const path = pin.manifest;
    const reading = await read(dirname(path), basename(path), MANIFEST_BYTES_CAP);
    if (reading.kind !== 'bytes') {
        return refused(reading.kind === 'missing' ? `${path} is not there` : `${path} ${reading.why}`);
    }
    const now = { ...pin, sha256: sha256Of(reading.bytes) };
    return bundleVersion(now, await readBundle(now, { read, platform }));
}
async function prune(dir, keep) {
    let names;
    try {
        names = await readdir(dir);
    }
    catch (error) {
        if (errorCode(error) === 'ENOENT') {
            return;
        }
        throw error;
    }
    for (const name of names) {
        const sha256 = COPY.exec(name)?.[1];
        if (sha256 !== undefined && !keep.has(sha256)) {
            await rm(join(dir, name), { recursive: true, force: true });
        }
    }
}
/** The operations over `ports`. */
export function terminalHostOps(ports) {
    return {
        found: async (pin) => {
            try {
                return await foundVersion(pin, ports.read, ports.readFile, ports.platform);
            }
            catch (error) {
                return refused(`its files cannot be read: ${errorMessage(error)}`);
            }
        },
        pinned: async (dir, pin) => versionOf(pin, 'path' in pin ? undefined : await keptManifest(dir, pin.sha256, ports.read)),
        serves: async (dir, pin) => {
            const answer = await hostCapabilities(dir, pin, ports);
            if (answer.kind !== 'known') {
                return { kind: 'failed', why: answer.why };
            }
            const { capabilities, secretEnvUnread } = answer;
            const { interfaces, requests, secretEnv } = capabilities;
            return {
                kind: 'serves',
                interfaces,
                requests,
                compatible: speaksOurMajor(capabilities),
                ...(secretEnv === undefined ? {} : { secretEnv }),
                ...(secretEnvUnread === undefined ? {} : { secretEnvUnread }),
            };
        },
        prune,
    };
}
/**
 * The real ports: this machine's files, each run held to the protocol's limits of time and output. `fileBytes` reads a
 * host of one file, as `teamrig check` does.
 */
export function nodeHostRunPorts(env, pid, fileBytes) {
    const suffix = String(pid);
    return {
        read: readBundleFile,
        readFile: async (path) => await fileBytes.read(path),
        stageFile: (dir) => privateStage(dir, suffix),
        stageBundle: (dir) => bundleStage(dir, suffix),
        run: nodeProgramRunner(PROTOCOL_TIME_LIMIT_MS, PROTOCOL_OUTPUT_CAP_BYTES),
        env,
        platform: process.platform,
    };
}
/** The real operations, over `nodeHostRunPorts`. */
export function nodeTerminalHosts(env, pid, fileBytes) {
    return terminalHostOps(nodeHostRunPorts(env, pid, fileBytes));
}

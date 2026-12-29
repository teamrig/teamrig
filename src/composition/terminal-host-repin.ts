import { readdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readBundleFile } from '../adapters/terminals/protocol/bundle-files.ts';
import { bundleStage } from '../adapters/terminals/protocol/bundle-stage.ts';
import { readBundle, type BundleReading, type ReadBundleFile } from '../adapters/terminals/protocol/bundle.ts';
import { protocolTerminal } from '../adapters/terminals/protocol/client.ts';
import { MANIFEST_BYTES_CAP, type HostManifest } from '../adapters/terminals/protocol/manifest.ts';
import { PROTOCOL_OUTPUT_CAP_BYTES, PROTOCOL_TIME_LIMIT_MS, sha256Of } from '../adapters/terminals/protocol/spawn.ts';
import { privateStage } from '../adapters/terminals/protocol/stage.ts';
import { speaksOurMajor } from '../adapters/terminals/protocol/wire.ts';
import type { PinnedHost, TerminalHostPin } from '../config/types.ts';
import { errorMessage, errorCode } from '../core/guards.ts';
import type { FileBytes } from '../core/file-bytes.ts';
import type { Env } from '../core/home.ts';
import { nodeProgramRunner } from '../core/program-runner.ts';
import type { TerminalPort } from '../plugin-api/index.ts';
import { keptManifest, type OneFileRead } from './terminal-host-pins.ts';
import { hostCapabilities, hostTransport, type HostRunPorts } from './terminal-host-run.ts';

/** One version of a host: what a pin of it names, and for a host of a manifest its version text and its files' hashes. */
export interface HostVersion {
  readonly pin: PinnedHost;
  readonly version?: string;
  readonly files?: ReadonlyMap<string, string>;
}

export type FoundVersion = { readonly kind: 'found'; readonly version: HostVersion } | { readonly kind: 'refused'; readonly why: string };

/**
 * What a host answered for its capabilities; `compatible` when it speaks an interface of teamrig's major, `secretEnv`
 * the texts it lists there, not checked yet, and `secretEnvUnread` what of that list could not be read.
 */
export type HostServes =
  | {
      readonly kind: 'serves';
      readonly interfaces: readonly string[];
      readonly requests: readonly string[];
      readonly compatible: boolean;
      readonly secretEnv?: readonly string[];
      readonly secretEnvUnread?: string;
    }
  | { readonly kind: 'failed'; readonly why: string };

/** What teamrig does with a pinned host's files; `dir` is the team's folder of copies (`terminalHostsDir`). */
export interface TerminalHostOps {
  /** The terminal port that runs the checked copy of a pin's files in `dir` for each request; making it runs nothing. */
  port(dir: string, pin: TerminalHostPin): Promise<TerminalPort>;
  /** The version the files a pin names are now, whatever the pin's hash; running nothing. */
  found(pin: PinnedHost): Promise<FoundVersion>;
  /** The version a pin names, its files from the copy kept in `dir` where there is one. */
  pinned(dir: string, pin: PinnedHost): Promise<HostVersion>;
  /** Copies a pin's checked files to `dir` and runs the copy once, for its capabilities. */
  serves(dir: string, pin: TerminalHostPin): Promise<HostServes>;
  /** Removes each copy in `dir` whose sha256 is not in `keep`. */
  prune(dir: string, keep: ReadonlySet<string>): Promise<void>;
}

/** A copy's folder, or the manifest kept beside it; a file of any other name in the folder is not teamrig's to remove. */
const COPY = /^([0-9a-f]{64})(?:\.json)?$/;

function versionOf(pin: PinnedHost, manifest: HostManifest | undefined): HostVersion {
  return manifest === undefined ? { pin } : { pin, version: manifest.version, files: manifest.files };
}

function refused(why: string): FoundVersion {
  return { kind: 'refused', why };
}

function bundleVersion(pin: PinnedHost, reading: BundleReading): FoundVersion {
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

async function foundVersion(pin: PinnedHost, read: ReadBundleFile, readFile: OneFileRead, platform: NodeJS.Platform): Promise<FoundVersion> {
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

async function prune(dir: string, keep: ReadonlySet<string>): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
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
export function terminalHostOps(ports: HostRunPorts): TerminalHostOps {
  return {
    port: async (dir, pin) => protocolTerminal(hostTransport(dir, pin, ports)),
    found: async (pin) => {
      try {
        return await foundVersion(pin, ports.read, ports.readFile, ports.platform);
      } catch (error) {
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
export function nodeHostRunPorts(env: Env, pid: number, fileBytes: Pick<FileBytes, 'read'>): HostRunPorts {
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
export function nodeTerminalHosts(env: Env, pid: number, fileBytes: Pick<FileBytes, 'read'>): TerminalHostOps {
  return terminalHostOps(nodeHostRunPorts(env, pid, fileBytes));
}

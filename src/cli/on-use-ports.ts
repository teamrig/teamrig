import type { FolderPrivacy } from '../core/folder-privacy.ts';
import type { Files } from '../core/files.ts';
import type { Sleep } from '../core/lock.ts';
import type { ProgramRunner } from '../core/program-runner.ts';
import type { SignInPorts } from '../core/sign-in.ts';
import type { UrlOpenerDeps } from '../core/url-opener.ts';
import type { ServePorts } from '../serve/ports.ts';
import type { SignInMachine } from './sign-in-ports.ts';

/*
 * Ports only `teamrig serve`, `doctor` and a connector's browser sign-in use, loaded at their first use. A guard thread
 * starts through node-main.ts, whose load graph hook-guard-closure.test.ts holds under a file ceiling; a static import
 * of these adapters would add files to every guard's start for commands a guard never runs. Only type imports sit at
 * this file's top for that reason.
 */

/** Builds the runner of an adapter's programs, held to the time limit (and output cap) the adapter's own module names. */
export type RunnerFor = (timeoutMs: number, maxBytes?: number) => ProgramRunner;

export interface FolderPrivacyOnUseDeps {
  readonly platform: NodeJS.Platform;
  readonly files: Pick<Files, 'realPath'>;
  readonly runnerFor: RunnerFor;
  readonly systemRoot: string | undefined;
}

/** This platform's folder privacy judge, its module loaded at the first `judge` and reused after. */
export function folderPrivacyOnUse(deps: FolderPrivacyOnUseDeps): FolderPrivacy {
  let loaded: Promise<FolderPrivacy> | undefined;
  return {
    judge: async (path) => {
      loaded ??= import('../core/folder-privacy.ts').then(({ FOLDER_PRIVACY_TIMEOUT_MS, nodeFolderPrivacy }) =>
        nodeFolderPrivacy({ platform: deps.platform, files: deps.files, run: deps.runnerFor(FOLDER_PRIVACY_TIMEOUT_MS), systemRoot: deps.systemRoot }),
      );
      return (await loaded).judge(path);
    },
  };
}

export interface ServePortsOnUseDeps {
  readonly files: Pick<Files, 'read' | 'remove'>;
  readonly sleep: Sleep;
  readonly runnerFor: RunnerFor;
  readonly platform: NodeJS.Platform;
}

/** `teamrig serve`'s node ports, their modules loaded at the first call and the same ports given at every call after. */
export function servePortsOnUse(deps: ServePortsOnUseDeps): () => Promise<ServePorts> {
  let loaded: Promise<ServePorts> | undefined;
  return () => {
    loaded ??= Promise.all([import('../serve/node-ports.ts'), import('../core/browser-opener.ts')]).then(([{ nodeServePorts }, { BROWSER_OPEN_TIMEOUT_MS }]) =>
      nodeServePorts({ files: deps.files, sleep: deps.sleep, programs: deps.runnerFor(BROWSER_OPEN_TIMEOUT_MS), platform: deps.platform }),
    );
    return loaded;
  };
}

export interface SignInOnUseDeps extends Pick<SignInMachine, 'kitHome' | 'lock'>, Pick<UrlOpenerDeps, 'platform' | 'env' | 'probe'> {
  readonly runnerFor: RunnerFor;
}

/** A browser sign-in's lock, loopback listener and URL opener, their modules loaded once, at the first use of any. */
export function signInOnUse(deps: SignInOnUseDeps): SignInPorts {
  let loaded: Promise<SignInPorts> | undefined;
  const ports = (): Promise<SignInPorts> => {
    loaded ??= Promise.all([import('./sign-in-ports.ts'), import('../core/node-callback-listener.ts'), import('../core/sign-in.ts')]).then(
      ([{ signInPortsOf }, { nodeCallbackListener }, { OPENER_MAX_BYTES, OPENER_TIMEOUT_MS }]) =>
        signInPortsOf({
          kitHome: deps.kitHome,
          lock: deps.lock,
          listen: nodeCallbackListener,
          opener: { platform: deps.platform, env: deps.env, probe: deps.probe, run: deps.runnerFor(OPENER_TIMEOUT_MS, OPENER_MAX_BYTES) },
        }),
    );
    return loaded;
  };
  return {
    lock: { hold: async (name, task) => (await ports()).lock.hold(name, task) },
    listen: { listen: async (port, state, waitMs) => (await ports()).listen.listen(port, state, waitMs) },
    open: { open: async (url) => (await ports()).open.open(url) },
  };
}

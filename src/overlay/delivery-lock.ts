// The overlay's packages as teamrig installs them (docs/design/overlay.md, T6118): a package.json and an npm lockfile
// written into the install folder, so `npm ci` fetches exactly these three packages and refuses any byte whose sha512
// differs, whatever registry the person's npm config names. The versions and integrity strings are the ones the
// security read checked; a bump of any of them is a new read, and a new lock is a new folder.
import { createHash } from 'node:crypto';

/** One package the lock pins: its name, exact version and the registry's sha512 integrity of its tarball. */
export interface PinnedPackage {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
}

/** The registry the lock's `resolved` URLs name; the person's npm config may still fetch through a mirror. */
export const OVERLAY_REGISTRY = 'https://registry.npmjs.org/';

export const NODE_PTY_PIN: PinnedPackage = {
  name: 'node-pty',
  version: '1.1.0',
  integrity: 'sha512-20JqtutY6JPXTUnL0ij1uad7Qe1baT46lyolh2sSENDd4sTzKZ4nmAFkeAARDKwmlLjPx6XKRlwRUxwjOy+lUg==',
};

export const XTERM_HEADLESS_PIN: PinnedPackage = {
  name: '@xterm/headless',
  version: '6.0.0',
  integrity: 'sha512-5Yj1QINYCyzrZtf8OFIHi47iQtI+0qYFPHmouEfG8dHNxbZ9Tb9YGSuLcsEwj9Z+OL75GJqPyJbyoFer80a2Hw==',
};

/** node-pty's one dependency (it asks for ^7.1.0), pinned here so its build step on Linux runs only this version. */
export const NODE_ADDON_API_PIN: PinnedPackage = {
  name: 'node-addon-api',
  version: '7.1.1',
  integrity: 'sha512-5m3bsyrjFWE1xf7nz7YXdN4udnVtXK6/Yfgn5qnahL6bCkf2yKt4k3nuTKAtT4r3IG8JNR2ncsIMdZuAzJjHQQ==',
};

/** Every package the install folder holds, each once. */
export const OVERLAY_PINS: readonly PinnedPackage[] = [NODE_PTY_PIN, XTERM_HEADLESS_PIN, NODE_ADDON_API_PIN];

/** Unpacked size the person is told before npm runs: node-pty ships every platform's binaries (T6261). */
export const OVERLAY_UNPACKED_MB = 64;

const PROJECT_NAME = 'teamrig-overlay';

/** The tarball URL npm records for a package on the registry: a scope's name keeps its scope in the path. */
function tarballOf(pin: PinnedPackage): string {
  const bare = pin.name.startsWith('@') ? pin.name.slice(pin.name.indexOf('/') + 1) : pin.name;
  return `${OVERLAY_REGISTRY}${pin.name}/-/${bare}-${pin.version}.tgz`;
}

/** The lock's entry for one installed package. */
function lockEntry(pin: PinnedPackage, extra: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return { version: pin.version, resolved: tarballOf(pin), integrity: pin.integrity, ...extra };
}

/** The package.json written beside the lock: the two packages the overlay loads, exact, and nothing else. */
export function overlayPackageText(): string {
  const manifest = {
    name: PROJECT_NAME,
    private: true,
    dependencies: { [XTERM_HEADLESS_PIN.name]: XTERM_HEADLESS_PIN.version, [NODE_PTY_PIN.name]: NODE_PTY_PIN.version },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** The npm lockfile (version 3) holding the three pins; npm ci installs exactly what it lists. */
export function overlayLockText(): string {
  const lock = {
    name: PROJECT_NAME,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: PROJECT_NAME, dependencies: { [XTERM_HEADLESS_PIN.name]: XTERM_HEADLESS_PIN.version, [NODE_PTY_PIN.name]: NODE_PTY_PIN.version } },
      [`node_modules/${XTERM_HEADLESS_PIN.name}`]: lockEntry(XTERM_HEADLESS_PIN, { license: 'MIT' }),
      [`node_modules/${NODE_ADDON_API_PIN.name}`]: lockEntry(NODE_ADDON_API_PIN, { license: 'MIT' }),
      [`node_modules/${NODE_PTY_PIN.name}`]: lockEntry(NODE_PTY_PIN, {
        hasInstallScript: true,
        license: 'MIT',
        dependencies: { [NODE_ADDON_API_PIN.name]: '^7.1.0' },
      }),
    },
  };
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** The install folder's name: the sha256 of the lock's bytes, so a changed lock never reuses an older folder. */
export function overlayFolderName(): string {
  return createHash('sha256').update(overlayLockText(), 'utf8').digest('hex');
}

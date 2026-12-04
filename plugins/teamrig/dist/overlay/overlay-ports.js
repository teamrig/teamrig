/** Why the overlay is off where nothing is installed. */
export const NOT_INSTALLED_WHY = 'its packages are not installed; run `teamrig overlay install --yes`';
/** The packages' answer where nothing is installed: the overlay stays off until the person installs it. */
export const PACKAGES_NOT_INSTALLED = { kind: 'missing', why: NOT_INSTALLED_WHY };

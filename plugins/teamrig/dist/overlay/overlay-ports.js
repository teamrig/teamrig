/** The packages' answer until the delivery step lands: none is loaded, so the overlay stays off. */
export const PACKAGES_NOT_INSTALLED = { kind: 'missing', why: 'its packages are not installed yet' };
/** The production packages source until the delivery step lands: it loads nothing from any folder. */
export async function packagesNotInstalled() {
    return PACKAGES_NOT_INSTALLED;
}

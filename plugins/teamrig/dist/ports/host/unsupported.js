export function unsupported(notice) {
    return { kind: 'unsupported', notice };
}
/** Whether a port's place holds an {@link Unsupported}: the core asks before it calls the port. */
export function isUnsupported(port) {
    return 'kind' in port && port.kind === 'unsupported' && 'notice' in port && typeof port.notice === 'string';
}
/** The port itself, or `undefined` where its host gave an {@link Unsupported} in its place. */
export function portIfSupported(port) {
    return isUnsupported(port) ? undefined : port;
}

/** `load`, run at the first call and answered from that one run after it. */
export function once(load) {
    let loaded;
    return () => (loaded ??= load());
}

/** The name of the chat connector `id`'s key; its other keys add `.` and a suffix. */
export function chatCredentialPrefix(id) {
    return `teamrig-chat-${id}`;
}
/**
 * Whether `name` is one of the chat connector `id`'s own keys: the prefix, or the prefix, a `.` and more. The
 * separator is one no connector id can hold (ids are lower-case words joined by `-`), so no two connectors' key names
 * overlap.
 */
export function isChatCredentialName(id, name) {
    const prefix = chatCredentialPrefix(id);
    return name === prefix || (name.startsWith(`${prefix}.`) && name.length > prefix.length + 1);
}
/** The lower-case host of `url`, or undefined when it does not parse. */
function hostOf(url) {
    return URL.canParse(url) ? new URL(url).hostname.toLowerCase() : undefined;
}
/** `http` held to `hosts`: a request to any other host is a failed result, sent nowhere. */
export function hostLimitedHttp(http, hosts) {
    const allowed = new Set(hosts.map((host) => host.toLowerCase()));
    return {
        send(request) {
            const host = hostOf(request.url);
            if (host === undefined || !allowed.has(host)) {
                return Promise.resolve({ kind: 'failed', reason: `the chat connector may reach only ${[...allowed].join(', ')}` });
            }
            return http.send(request);
        },
    };
}
/** `store` read only by the chat connector `id`'s own names; any other name reads as failed, never looked up. */
export function ownKeyCredentials(store, id) {
    const prefix = chatCredentialPrefix(id);
    const refused = (name) => ({ kind: 'failed', reason: `${name} is not one of the chat connector ${id}'s keys (${prefix}, or ${prefix}.<name>)` });
    return {
        label: store.label,
        prefix,
        saveCommand: (name) => store.saveCommand(name),
        read: (name) => (isChatCredentialName(id, name) ? store.read(name) : Promise.resolve(refused(name))),
    };
}

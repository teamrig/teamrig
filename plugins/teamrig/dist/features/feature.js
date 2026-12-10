/**
 * What a connector is to the team: where its issues live, where its code and pull requests do, or the chat app the
 * user reads its notices on (#2473).
 */
export const CONNECTOR_KINDS = ['tracker', 'codehost', 'chat'];
export function isConnectorKind(value) {
    return CONNECTOR_KINDS.some((kind) => kind === value);
}

import { featuresOf, type FeatureSide } from '../features/registry.ts';
import type { Support } from '../plugin-api/support.ts';

export const SUPPORTED: Support = { kind: 'supported', proofs: [] };
export const UNSUPPORTED: Support = { kind: 'unsupported', notice: 'the tool has no such thing' };

/** A manifest of one side as loaded data: every row `support`, then the rows of `over` in place of theirs. */
export function manifestOf(side: FeatureSide, support: Support = SUPPORTED, over: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { ...Object.fromEntries(featuresOf(side).map((row) => [row.id, support])), ...over };
}

/** A host declaration as loaded data, with the fields of `over` in place of its own. */
export function hostDeclarationData(over: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { apiVersion: '2.0.0', id: 'some-cli', name: 'Some CLI', sessionVariables: { marks: ['SOME_CLI_AGENT'], identity: [] }, repoGlobs: [], manifest: manifestOf('host'), ...over };
}

/** A terminal declaration as loaded data, with the fields of `over` in place of its own. */
export function terminalDeclarationData(over: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { apiVersion: '2.0.0', id: 'some-terminal', name: 'Some Terminal', place: { label: 'Some Terminal tab', defaultOn: [], beside: 'none' }, manifest: manifestOf('terminal'), ...over };
}

/** The chat rows of a connector manifest, each unsupported: what a tracker or code host says of them. */
export function noChatRows(): Record<string, Support> {
  return Object.fromEntries(featuresOf('connector').filter((row) => row.group === 'chat').map((row) => [row.id, UNSUPPORTED]));
}

/** A connector declaration as loaded data, a tracker and a code host, with the fields of `over` in place of its own. */
export function connectorDeclarationData(over: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return { apiVersion: '2.0.0', id: 'some-tool', name: 'Some Tool', kinds: ['tracker', 'codehost'], refPrefix: 'st:', configKeys: {}, manifest: manifestOf('connector', SUPPORTED, noChatRows()), ...over };
}

/** A chat connector declaration as loaded data: the chat rows supported, the rest not; `over` in place of its fields. */
export function chatDeclarationData(over: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const chat = Object.fromEntries(featuresOf('connector').filter((row) => row.group === 'chat').map((row) => [row.id, SUPPORTED]));
  return { apiVersion: '2.4.0', id: 'some-chat', name: 'Some Chat', kinds: ['chat'], refPrefix: 'sc:', configKeys: {}, chatHosts: ['api.chat.example'], manifest: manifestOf('connector', UNSUPPORTED, chat), ...over };
}

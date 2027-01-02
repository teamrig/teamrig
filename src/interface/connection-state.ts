import { INTERFACE_VERSION } from './version.ts';

/**
 * How a front end's connection to one machine stands. `too-old`: the core does not speak what the front end needs;
 * `locked`: the sign-in on this device ended; `failing`: an error the person can retry.
 */
export const CONNECTION_STATES = ['connecting', 'live', 'offline', 'too-old', 'locked', 'failing'] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

export function isConnectionState(text: string): text is ConnectionState {
  return CONNECTION_STATES.some((state) => state === text);
}

/** The connection's state, the same on every route. The side that holds the connection writes it, not the far core. */
export interface StateMessage {
  readonly interface: string;
  readonly message: 'state';
  readonly state: ConnectionState;
  /** When the connection came to this state, as an ISO instant. */
  readonly since: string;
  /** What went wrong, as one plain line for a person; null when there is nothing to say. */
  readonly reason: string | null;
}

export function stateMessage(state: ConnectionState, since: string, reason: string | null): StateMessage {
  return { interface: INTERFACE_VERSION, message: 'state', state, since, reason };
}

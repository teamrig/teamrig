/**
 * `teamrig merge`'s flags and switches, apart from the command so the command table and the queue's dispatcher, which
 * reads each parked merge's arguments as the CLI would, share one list without loading the whole merge at start.
 */
export const MERGE_FLAGS: readonly string[] = ['session', 'detached-run', 'arrived-at'];

export const MERGE_SWITCHES: readonly string[] = ['keep-remote', 'no-delete-local', 'detach', 'claimed'];

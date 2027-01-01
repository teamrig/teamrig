/** Whether a host's person is signed in: `unknown` when its status step cannot tell, never a guess at `yes`. */
export type SignedIn = 'yes' | 'no' | 'unknown';

/**
 * How the host's own status step ended: its exit code and what it printed on each stream, kept apart, since a host may
 * say its sign-in on either.
 */
export interface SignInStatus {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Whether the host's person is signed in, read before an install asks its questions so a signed-out AI CLI shows its
 * fix first. The core runs `statusStep` through the host's own program, which knows its login wherever it keeps it
 * (a file, the system's keyring or keychain), and hands its end to `signedIn`. The port names only the step and how
 * to read it: it runs nothing and keeps no value the step prints, such as an account's address.
 */
export interface HostAccount {
  /** The arguments to the host's program that report its sign-in without asking anything. */
  readonly statusStep: readonly string[];
  /** Reads the step's end; output it cannot read is `unknown`. */
  signedIn(status: SignInStatus): SignedIn;
  /** The step, on one line, that signs the person in: the fix a signed-out host shows. */
  readonly signIn: string;
}
